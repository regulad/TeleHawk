namespace TeleHawk.Server;

/// <summary>
/// Who may talk to the server. Binding to loopback keeps other machines out, but not the web pages
/// open in a browser on this one: these rules stop a page from another origin, or from a host name
/// rebound to a loopback address, from watching the screen or pressing buttons.
/// </summary>
public static class AccessRules
{
    /// <summary>Loopback names, and the tailnet names that <c>tailscale serve</c> passes through.</summary>
    public static bool HostAllowed(string? hostHeader)
    {
        if (!TryParseAuthority(hostHeader, out var host))
        {
            return false;
        }

        var name = host.DnsSafeHost;
        return name is "127.0.0.1" or "::1" or "localhost"
            || name.EndsWith(".ts.net", StringComparison.OrdinalIgnoreCase);
    }

    /// <summary>
    /// A browser always sends Origin on a WebSocket, and it must name the very host that was asked.
    /// A client that sends none isn't a browser acting for some web page.
    /// </summary>
    public static bool OriginAllowed(string? origin, string? hostHeader)
    {
        if (origin is null)
        {
            return true;
        }

        return Uri.TryCreate(origin, UriKind.Absolute, out var page)
            && TryParseAuthority(hostHeader, out var host)
            && string.Equals(page.Authority, host.Authority, StringComparison.OrdinalIgnoreCase);
    }

    private static bool TryParseAuthority(string? hostHeader, out Uri uri)
    {
        uri = null!;
        return !string.IsNullOrEmpty(hostHeader)
            && hostHeader!.IndexOfAny(['/', '@', '?', '#']) < 0
            && Uri.TryCreate("http://" + hostHeader, UriKind.Absolute, out uri!);
    }
}
