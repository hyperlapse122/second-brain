using Microsoft.InformationProtection;

namespace Mip;

/// <summary>
/// Holds the tokens of the requests currently in flight, keyed by identity. The MIP SDK calls the auth delegate from
/// its own native threads, so the delegate cannot see request-scoped state such as AsyncLocal. It looks tokens up by
/// the identity its engine was created for instead.
/// </summary>
public sealed class TokenStore
{
    internal sealed class Entry
    {
        public Dictionary<string, string> Tokens = new(StringComparer.OrdinalIgnoreCase);
        public int Leases;
        public string? MissedResource;
    }

    private readonly object gate = new();
    private readonly Dictionary<string, Entry> entries = new(StringComparer.OrdinalIgnoreCase);

    /// <summary>Registers the request's tokens until the lease is disposed. Newer tokens replace older ones.</summary>
    public TokenLease Acquire(MipAuth auth)
    {
        lock (gate)
        {
            if (!entries.TryGetValue(auth.Identity, out var entry))
                entries[auth.Identity] = entry = new Entry();
            foreach (var (resource, token) in auth.Tokens) entry.Tokens[resource] = token;
            entry.Leases++;
            return new TokenLease(this, auth.Identity, entry);
        }
    }

    internal string? Resolve(string identity, string? resource)
    {
        lock (gate)
        {
            if (!entries.TryGetValue(identity, out var entry)) return null;
            var token = TokenResolver.Resolve(entry.Tokens, resource);
            if (token is null) entry.MissedResource ??= resource ?? "";
            return token;
        }
    }

    private void Release(string identity, Entry entry)
    {
        lock (gate)
        {
            if (--entry.Leases == 0) entries.Remove(identity);
        }
    }

    private string? ReadMissed(Entry entry)
    {
        lock (gate) return entry.MissedResource;
    }

    public sealed class TokenLease : IDisposable
    {
        private readonly TokenStore store;
        private readonly string identity;
        private readonly Entry entry;
        private int disposed;

        internal TokenLease(TokenStore store, string identity, Entry entry)
        {
            this.store = store;
            this.identity = identity;
            this.entry = entry;
        }

        /// <summary>The first resource the SDK asked for that the request had no token for, if any.</summary>
        public string? MissedResource => store.ReadMissed(entry);

        public void Dispose()
        {
            if (Interlocked.Exchange(ref disposed, 1) == 0) store.Release(identity, entry);
        }
    }
}

/// <summary>Answers the SDK's token challenges from the in-flight request tokens of one identity, and only for a
/// challenge whose authority is a Microsoft sign-in host.</summary>
public sealed class StoreAuthDelegate(TokenStore store, string identity) : IAuthDelegate
{
    public string AcquireToken(Identity _, string authority, string resource, string claims) =>
        TokenResolver.IsMicrosoftLogin(authority) ? store.Resolve(identity, resource) ?? "" : "";
}

/// <summary>The service never prompts a person, so the SDK's service consent is always granted.</summary>
public sealed class AcceptConsentDelegate : IConsentDelegate
{
    public Consent GetUserConsent(string url) => Consent.AcceptAlways;
}
