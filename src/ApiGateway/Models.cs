namespace ApiGateway;

public static class Roles
{
    public const string Admin = "Admin";
    public const string User = "User";
    public static readonly string[] All = { Admin, User };
}

public class UserEntity
{
    public Guid Id { get; set; } = Guid.NewGuid();
    public string Email { get; set; } = "";          // always lower-case
    public string DisplayName { get; set; } = "";
    public string PasswordHash { get; set; } = "";
    public string Role { get; set; } = Roles.User;
    public bool IsActive { get; set; } = true;
    public DateTime CreatedAt { get; set; } = DateTime.Now;
    public static class AuthSources
    {
        public const string Local = "Local";
        public const string Ad = "AD";
    }

    // inside UserEntity:
    public string AuthSource { get; set; } = AuthSources.Local;
}

public class LoginLogEntry
{
    public Guid Id { get; set; } = Guid.NewGuid();
    public DateTime At { get; set; } = DateTime.UtcNow;
    public string Username { get; set; } = "";     // as typed
    public string? Email { get; set; }
    public bool Success { get; set; }
    public string Result { get; set; } = "";       // Success, BadPassword, UnknownUser, Disabled, DirectoryUnavailable, RateLimited, Error
    public string Method { get; set; } = "";       // Local or Windows
    public string? Ip { get; set; }
    public string? UserAgent { get; set; }
}

public class AuditEntry
{
    public Guid Id { get; set; } = Guid.NewGuid();
    public DateTime At { get; set; } = DateTime.UtcNow;
    public string? UserEmail { get; set; }
    public string? UserName { get; set; }
    public string Action { get; set; } = "";
    public string Method { get; set; } = "";
    public string Path { get; set; } = "";
    public int Status { get; set; }
    public string Outcome { get; set; } = "";      // Success, Denied, Failed
    public string? Target { get; set; }            // the request id, process key, connection or user
    public string? Ip { get; set; }
    public string? Detail { get; set; }
    public string Source { get; set; } = "User";   // User or System
}

public record UserInfo(string Email, string Role, bool IsActive);

public record LoginRequest(string Email, string Password, string? Method = null);
public record CreateUserRequest(string? Email, string? DisplayName, string? Password, string? Role);
public record UpdateUserRequest(bool? IsActive, string? Role, string? NewPassword);
public record ChangePasswordRequest(string? CurrentPassword, string? NewPassword);