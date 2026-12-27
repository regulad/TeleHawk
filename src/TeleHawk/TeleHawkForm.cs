using System.Drawing;
using System.IO;
using System.Net;
using System.Windows.Forms;
using BizHawk.Client.Common;
using BizHawk.Client.EmuHawk;
using BizHawk.Emulation.Common;
using BizHawk.Emulation.Cores.Consoles.Nintendo.NDS;
using TeleHawk.Server;

namespace TeleHawk;

/// <summary>
/// The BizHawk external tool: it feeds the server each frame's picture and sound, and applies the
/// client's input before the next one. The server runs while this window is open.
/// </summary>
[ExternalTool("TeleHawk", Description = "Play this DS game from a phone's browser")]
[ExternalToolApplicability.SingleSystem(VSystemID.Raw.NDS)]
public sealed class TeleHawkForm : ToolFormBase, IExternalToolForm
{
    // How often to read the core's screen settings, which the user can change at any time, in frames.
    private const int SettingsInterval = 30;

    private readonly Label _status = new() { Dock = DockStyle.Fill, Padding = new Padding(8) };
    private readonly System.Windows.Forms.Timer _refresh = new() { Interval = 1000 };
    // BizHawk's fast-forward hotkey, held.
    private readonly OverrideAdapter _fastForward = new();
    private bool _rewinding;
    private StreamServer? _server;
    private string? _failure;
    private DsScreenSettings _screens;
    private int _frame;

    public TeleHawkForm()
    {
        ClientSize = new Size(460, 170);
        MinimumSize = Size;
        Controls.Add(_status);
        _fastForward.SetButton("Fast Forward", true);
        _refresh.Tick += (_, _) => ShowStatus();
        Load += (_, _) => StartServer();
        FormClosed += (_, _) => StopServer();
    }

    public ApiContainer? _apiContainer { get; set; }

    [RequiredService]
    public IEmulator? CurrentEmulator { get; set; }

    [RequiredService]
    public IVideoProvider? VideoProvider { get; set; }

    [RequiredService]
    public ISoundProvider? SoundProvider { get; set; }

    protected override string WindowTitleStatic => "TeleHawk";

    private ApiContainer Apis => _apiContainer!;

    public override void Restart()
    {
        _frame = 0;
    }

    // Each pass of BizHawk's loop, before it decides how to step: rewind and fast-forward are held as
    // keys on this PC would hold them, so that nothing in BizHawk's settings changes.
    protected override void GeneralUpdate()
    {
        var speed = _server?.Speed ?? PlaybackSpeed.Play;
        SetRewinding(speed == PlaybackSpeed.Rewind);
        if (speed == PlaybackSpeed.FastForward)
        {
            InputManager.ClientControls.Overrides(_fastForward);
        }
    }

    protected override void UpdateBefore() => ApplyInput();

    protected override void FastUpdateBefore() => ApplyInput();

    protected override void UpdateAfter() => Publish();

    protected override void FastUpdateAfter() => Publish();

    private static byte[]? EmbeddedAsset(string name)
    {
        using var resource = typeof(TeleHawkForm).Assembly.GetManifestResourceStream("web/" + name);
        if (resource is null)
        {
            return null;
        }

        using var copy = new MemoryStream();
        resource.CopyTo(copy);
        return copy.ToArray();
    }

    private void StartServer()
    {
        var server = new StreamServer(Protocol.DefaultPort, EmbeddedAsset);
        try
        {
            server.Start();
            _server = server;
            _failure = null;
        }
        catch (HttpListenerException e)
        {
            server.Dispose();
            _failure = $"Could not listen on port {Protocol.DefaultPort}: {e.Message}";
        }

        _refresh.Start();
        ShowStatus();
    }

    // Only changed when this tool's client asks, so that TAStudio's own rewinding is left alone.
    private void SetRewinding(bool rewinding)
    {
        if (rewinding != _rewinding)
        {
            MainForm.PressRewind = _rewinding = rewinding;
        }
    }

    private void StopServer()
    {
        _refresh.Stop();
        SetRewinding(false);
        _server?.Dispose();
        _server = null;
    }

    private void ShowStatus()
    {
        if (_server is not { } server)
        {
            _status.Text = _failure;
            return;
        }

        var stats = server.Stats;
        _status.Text = string.Join(
            Environment.NewLine,
            $"On this PC: http://127.0.0.1:{server.Port}/",
            $"For your phone: tailscale serve --bg {server.Port}",
            server.HasClient ? "A client is connected." : "Waiting for a client.",
            stats.Picture ?? "No picture sent yet.",
            $"Frames sent: {stats.Frames}, unchanged: {stats.Unchanged}",
            $"Average frame: {stats.AverageFrameKilobytes:0.0} kB, prepared in {stats.AverageEncodeMilliseconds:0.0} ms",
            stats.Failure is { } failure ? $"Last error: {failure}" : "");
    }

    private void ApplyInput()
    {
        if (_server is not { } server)
        {
            return;
        }

        var input = server.TakeInput();
        for (var bit = 0; bit < Protocol.Buttons.Count; bit++)
        {
            if (input.IsPressed(bit))
            {
                Apis.Joypad.Set(Protocol.Buttons[bit], true);
            }
        }

        // The stylus goes through the override adapter, which replaces what this PC's input says.
        // Joypad.SetAnalog makes a sticky hold instead, which BizHawk XORs with the PC's axes: with the
        // touch screen bound to the mouse, as it is by default, the core would get the screen's center.
        // Overrides last one frame, and setting a button applies the axes with it.
        if (input.Touching)
        {
            InputManager.ButtonOverrideAdapter.SetAxis("Touch X", input.TouchX);
            InputManager.ButtonOverrideAdapter.SetAxis("Touch Y", input.TouchY);
            Apis.Joypad.Set("Touch", true);
        }
    }

    private void Publish()
    {
        if (_server is not { HasClient: true } server)
        {
            return;
        }

        if (_frame++ % SettingsInterval == 0 && CurrentEmulator is ISettable<NDS.NDSSettings, NDS.NDSSyncSettings> core)
        {
            _screens = ScreenSettings(core.GetSettings());
        }

        // Reading the core's buffer takes nothing from BizHawk's own speakers: a waterbox core
        // (WaterboxCore.GetSamplesSync) hands out the frame's samples without consuming them.
        SoundProvider!.GetSamplesSync(out var samples, out var count);
        server.PublishAudio(samples, count);
        server.PublishFrame(VideoProvider!.GetVideoBuffer(), VideoProvider.BufferWidth, VideoProvider.BufferHeight, _screens);
    }

    private static DsScreenSettings ScreenSettings(NDS.NDSSettings settings) => new(
        settings.ScreenLayout switch
        {
            NDS.ScreenLayoutKind.Vertical => DsLayout.Vertical,
            NDS.ScreenLayoutKind.Horizontal => DsLayout.Horizontal,
            NDS.ScreenLayoutKind.Hybrid => DsLayout.Hybrid,
            NDS.ScreenLayoutKind.Top => DsLayout.TopOnly,
            NDS.ScreenLayoutKind.Bottom => DsLayout.BottomOnly,
            _ => DsLayout.Natural,
        },
        settings.ScreenRotation switch
        {
            NDS.ScreenRotationKind.Rotate90 => 90,
            NDS.ScreenRotationKind.Rotate180 => 180,
            NDS.ScreenRotationKind.Rotate270 => 270,
            _ => 0,
        },
        settings.ScreenGap,
        settings.ScreenInvert);
}
