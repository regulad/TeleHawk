using System.Web.Script.Serialization;

namespace TeleHawk.Server;

/// <summary>
/// The wire protocol of the WebSocket. A client learns every value here from the server's messages,
/// so that none of it is written down a second time on its side.
/// </summary>
/// <remarks>
/// Server to client: text messages are JSON (hello once, then video before the first frame and
/// whenever the picture's arrangement changes). A binary message is a kind byte and a flags byte,
/// which keeps the payload 16-bit aligned, then either one H.264 access unit (Annex B) or
/// interleaved signed 16-bit little-endian stereo samples.
/// Client to server: binary messages of <see cref="InputLength"/> bytes holding the whole input
/// state: a little-endian 16-bit button mask, whether the stylus is down, and its x and y.
/// </remarks>
public static class Protocol
{
    // Generated with PowerShell 7.6.11's `Get-Random -Minimum 20000 -Maximum 32768`.
    public const int DefaultPort = 20138;

    public const byte VideoKind = 1;
    public const byte AudioKind = 2;
    public const byte KeyFrameFlag = 1;
    public const int HeaderLength = 2;
    public const int InputLength = 5;

    /// <summary>Sent to a client when a newer one takes over. RFC 6455 reserves 4000-4999 for applications.</summary>
    public const int ReplacedCloseCode = 4000;

    // BizHawk's sound providers emit 44.1 kHz 16-bit stereo (ISoundProvider's convention).
    public const int SampleRate = 44100;
    public const int Channels = 2;

    /// <summary>BizHawk's names for the DS buttons. A button's index is its bit in the input mask.</summary>
    public static readonly IReadOnlyList<string> Buttons =
        ["Up", "Down", "Left", "Right", "A", "B", "X", "Y", "L", "R", "Start", "Select"];

    public static string Hello() => Json(new
    {
        type = "hello",
        kinds = new { video = VideoKind, audio = AudioKind },
        headerLength = HeaderLength,
        keyFrameFlag = KeyFrameFlag,
        replacedCloseCode = ReplacedCloseCode,
        sampleRate = SampleRate,
        buttons = Buttons,
        touchWidth = DsScreens.ScreenWidth,
        touchHeight = DsScreens.ScreenHeight,
    });

    /// <param name="codec">The RFC 6381 codec string of the stream that follows.</param>
    /// <param name="picture">The arrangement of the encoded picture.</param>
    public static string Video(string codec, ComposedPicture picture) => Json(new
    {
        type = "video",
        codec,
        width = picture.Width,
        height = picture.Height,
        colorSpace = H264Encoder.ColorSpace,
        top = picture.Top?.ToArray(),
        bottom = picture.Bottom?.ToArray(),
    });

    public static bool TryParseInput(byte[] message, int count, out InputState state)
    {
        // Any byte is a valid x, since the screen is 256 wide; a y can be out of range.
        if (count != InputLength || message[4] >= DsScreens.ScreenHeight)
        {
            state = default;
            return false;
        }

        state = new InputState((ushort)(message[0] | (message[1] << 8)), message[2] != 0, message[3], message[4]);
        return true;
    }

    private static string Json(object message) => new JavaScriptSerializer().Serialize(message);
}
