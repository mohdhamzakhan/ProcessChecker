using Microsoft.EntityFrameworkCore;

namespace ApiGateway;

public class GatewayDb : DbContext
{
    public GatewayDb(DbContextOptions<GatewayDb> options) : base(options) { }

    public DbSet<UserEntity> Users => Set<UserEntity>();
    public DbSet<LoginLogEntry> LoginLog => Set<LoginLogEntry>();
    public DbSet<AuditEntry> Audit => Set<AuditEntry>();

    protected override void OnModelCreating(ModelBuilder b)
    {
        b.HasDefaultSchema(Environment.GetEnvironmentVariable("ORACLE_SCHEMA") ?? "PROCESSCHECKER");

        b.Entity<UserEntity>(e =>
        {
            e.ToTable("PC_USERS");
            e.Property(x => x.Id).ValueGeneratedNever();
            e.Property(x => x.Email).HasMaxLength(200);
            e.Property(x => x.DisplayName).HasMaxLength(200);
            e.Property(x => x.PasswordHash).HasMaxLength(300);
            e.Property(x => x.Role).HasMaxLength(20);
            e.HasIndex(x => x.Email).IsUnique();
            e.Property(x => x.AuthSource).HasColumnName("AUTH_SOURCE").HasMaxLength(10);
        });
        b.Entity<LoginLogEntry>(e =>
        {
            e.ToTable("PC_LOGIN_LOG");
            e.Property(x => x.Id).HasColumnName("ID").ValueGeneratedNever();
            e.Property(x => x.At).HasColumnName("AT");
            e.Property(x => x.Username).HasColumnName("USERNAME").HasMaxLength(200);
            e.Property(x => x.Email).HasColumnName("EMAIL").HasMaxLength(200);
            e.Property(x => x.Success).HasColumnName("SUCCESS");
            e.Property(x => x.Result).HasColumnName("RESULT").HasMaxLength(40);
            e.Property(x => x.Method).HasColumnName("METHOD").HasMaxLength(20);
            e.Property(x => x.Ip).HasColumnName("IP").HasMaxLength(64);
            e.Property(x => x.UserAgent).HasColumnName("USER_AGENT").HasMaxLength(300);
            e.HasIndex(x => x.At);
        });
        b.Entity<AuditEntry>(e =>
        {
            e.ToTable("PC_AUDIT");
            e.Property(x => x.Id).HasColumnName("ID").ValueGeneratedNever();
            e.Property(x => x.At).HasColumnName("AT");
            e.Property(x => x.UserEmail).HasColumnName("USER_EMAIL").HasMaxLength(200);
            e.Property(x => x.UserName).HasColumnName("USER_NAME").HasMaxLength(200);
            e.Property(x => x.Action).HasColumnName("ACTION").HasMaxLength(100);
            e.Property(x => x.Method).HasColumnName("METHOD").HasMaxLength(10);
            e.Property(x => x.Path).HasColumnName("PATH").HasMaxLength(500);
            e.Property(x => x.Status).HasColumnName("STATUS");
            e.Property(x => x.Outcome).HasColumnName("OUTCOME").HasMaxLength(20);
            e.Property(x => x.Target).HasColumnName("TARGET").HasMaxLength(200);
            e.Property(x => x.Ip).HasColumnName("IP").HasMaxLength(64);
            e.Property(x => x.Detail).HasColumnName("DETAIL").HasMaxLength(500);
            e.Property(x => x.Source).HasColumnName("SOURCE").HasMaxLength(20);
            e.HasIndex(x => x.At);
            e.HasIndex(x => x.Target);
        });
    }
}