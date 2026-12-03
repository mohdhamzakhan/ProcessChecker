using System.Globalization;

namespace ProcessChecker.Contracts;

/// A small, safe calculator (no scripts) for formulas such as "quantity * price" or "round(amount * 1.18, 2)".
public static class Calc
{
    private static readonly Dictionary<string, (int Min, int Max)> Funcs = new(StringComparer.OrdinalIgnoreCase)
    {
        ["round"] = (1, 2),
        ["floor"] = (1, 1),
        ["ceil"] = (1, 1),
        ["abs"] = (1, 1),
        ["min"] = (2, 10),
        ["max"] = (2, 10),
    };

    private abstract record Node;
    private sealed record Num(decimal V) : Node;
    private sealed record Var(string Name) : Node;
    private sealed record Neg(Node A) : Node;
    private sealed record Bin(char Op, Node A, Node B) : Node;
    private sealed record Fn(string Name, List<Node> Args) : Node;

    private enum K { Num, Id, Op }
    private readonly record struct Tok(K Kind, string Text, decimal Value);

    private static bool IsAlpha(char c) => c is (>= 'a' and <= 'z') or (>= 'A' and <= 'Z') or '_';

    private sealed class Parser
    {
        private readonly List<Tok> _t = new();
        private int _p, _depth;
        public readonly List<string> Names = new();

        public Parser(string src)
        {
            if (src.Length > 300) throw new FormatException("The formula is too long (300 characters).");
            var i = 0;
            while (i < src.Length)
            {
                var c = src[i];
                if (char.IsWhiteSpace(c)) { i++; continue; }
                if (char.IsDigit(c) || c == '.')
                {
                    var s = i;
                    while (i < src.Length && (char.IsDigit(src[i]) || src[i] == '.')) i++;
                    var text = src[s..i];
                    if (!decimal.TryParse(text, NumberStyles.AllowDecimalPoint, CultureInfo.InvariantCulture, out var v))
                        throw new FormatException($"'{text}' is not a valid number.");
                    _t.Add(new Tok(K.Num, text, v));
                    continue;
                }
                if (IsAlpha(c))
                {
                    var s = i;
                    while (i < src.Length && (IsAlpha(src[i]) || char.IsDigit(src[i]) || src[i] == '.')) i++;
                    _t.Add(new Tok(K.Id, src[s..i], 0));
                    continue;
                }
                if ("+-*/%(),".Contains(c)) { _t.Add(new Tok(K.Op, c.ToString(), 0)); i++; continue; }
                throw new FormatException($"The character '{c}' is not allowed.");
            }
        }

        private Tok? Peek => _p < _t.Count ? _t[_p] : (Tok?)null;
        private bool IsOp(string s) => Peek is { Kind: K.Op } t && t.Text == s;

        public Node Parse()
        {
            var n = Expr();
            if (_p < _t.Count) throw new FormatException($"Something does not belong here: '{_t[_p].Text}'.");
            return n;
        }

        private Node Expr()
        {
            var l = Term();
            while (IsOp("+") || IsOp("-")) { var op = _t[_p++].Text[0]; l = new Bin(op, l, Term()); }
            return l;
        }

        private Node Term()
        {
            var l = Unary();
            while (IsOp("*") || IsOp("/") || IsOp("%")) { var op = _t[_p++].Text[0]; l = new Bin(op, l, Unary()); }
            return l;
        }

        private Node Unary()
        {
            if (IsOp("-")) { _p++; return new Neg(Unary()); }
            if (IsOp("+")) { _p++; return Unary(); }
            return Primary();
        }

        private Node Primary()
        {
            if (_p >= _t.Count) throw new FormatException("The formula ends too early.");
            var t = _t[_p++];
            if (t.Kind == K.Num) return new Num(t.Value);

            if (t.Kind == K.Op && t.Text == "(")
            {
                if (++_depth > 40) throw new FormatException("Too many brackets.");
                var e = Expr();
                if (!IsOp(")")) throw new FormatException("A closing bracket ')' is missing.");
                _p++; _depth--;
                return e;
            }

            if (t.Kind == K.Id)
            {
                if (IsOp("("))
                {
                    if (!Funcs.TryGetValue(t.Text, out var lim))
                        throw new FormatException($"Unknown function '{t.Text}'. Use round, floor, ceil, abs, min or max.");
                    _p++;
                    var args = new List<Node>();
                    if (!IsOp(")"))
                    {
                        args.Add(Expr());
                        while (IsOp(",")) { _p++; args.Add(Expr()); }
                    }
                    if (!IsOp(")")) throw new FormatException($"A closing bracket ')' is missing after {t.Text}.");
                    _p++;
                    if (args.Count < lim.Min || args.Count > lim.Max)
                        throw new FormatException($"{t.Text} needs {lim.Min}{(lim.Max != lim.Min ? $" to {lim.Max}" : "")} value(s).");
                    return new Fn(t.Text.ToLowerInvariant(), args);
                }
                Names.Add(t.Text);
                return new Var(t.Text);
            }
            throw new FormatException($"Something does not belong here: '{t.Text}'.");
        }
    }

    private static decimal? Eval(Node n, Func<string, decimal?> look)
    {
        try
        {
            switch (n)
            {
                case Num x: return x.V;
                case Var v: return look(v.Name);
                case Neg g:
                    {
                        var a = Eval(g.A, look);
                        return a.HasValue ? -a.Value : (decimal?)null;
                    }
                case Bin b:
                    {
                        var l = Eval(b.A, look);
                        var r = Eval(b.B, look);
                        if (l is null || r is null) return null;
                        switch (b.Op)
                        {
                            case '+': return l.Value + r.Value;
                            case '-': return l.Value - r.Value;
                            case '*': return l.Value * r.Value;
                            case '/': return r.Value == 0 ? (decimal?)null : l.Value / r.Value;
                            default: return r.Value == 0 ? (decimal?)null : l.Value % r.Value;
                        }
                    }
                case Fn f:
                    {
                        var vals = new List<decimal>();
                        foreach (var arg in f.Args)
                        {
                            var val = Eval(arg, look);
                            if (val is null) return null;
                            vals.Add(val.Value);
                        }
                        switch (f.Name)
                        {
                            case "round":
                                return decimal.Round(vals[0], Math.Clamp(vals.Count > 1 ? (int)vals[1] : 0, 0, 8), MidpointRounding.AwayFromZero);
                            case "floor": return decimal.Floor(vals[0]);
                            case "ceil": return decimal.Ceiling(vals[0]);
                            case "abs": return Math.Abs(vals[0]);
                            case "min": return vals.Min();
                            default: return vals.Max();
                        }
                    }
            }
        }
        catch (OverflowException) { }
        return null;
    }

    /// null = the formula is fine. Otherwise the reason. `names` are the fields it uses.
    public static string? Validate(string? formula, out List<string> names)
    {
        names = new List<string>();
        if (string.IsNullOrWhiteSpace(formula)) return "The formula is empty.";
        try
        {
            var p = new Parser(formula);
            p.Parse();
            names = p.Names.Distinct(StringComparer.OrdinalIgnoreCase).ToList();
            return null;
        }
        catch (FormatException ex) { return ex.Message; }
    }

    /// null when the formula is not valid, a value is missing, or it divides by zero.
    public static decimal? Evaluate(string? formula, Func<string, decimal?> lookup)
    {
        if (string.IsNullOrWhiteSpace(formula)) return null;
        try { return Eval(new Parser(formula).Parse(), lookup); }
        catch (FormatException) { return null; }
    }
}