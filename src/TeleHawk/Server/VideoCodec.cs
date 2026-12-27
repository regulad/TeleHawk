using System.Runtime.InteropServices;
using Vortice.MediaFoundation;

namespace TeleHawk.Server;

/// <summary>A video codec the server can offer: how to find its encoder, and how a browser names it.</summary>
public sealed class VideoCodec
{
    // From mfapi.h.
    private const uint SynchronousTransform = 0x1;
    private const uint HardwareTransform = 0x4;
    private const uint SortAndFilter = 0x40;

    /// <summary>
    /// The largest picture a client is asked about: two screens at four times their size. The codec
    /// strings' levels cover it at 60 frames a second.
    /// </summary>
    public const int ProbeWidth = 4 * DsScreens.ScreenWidth;

    public const int ProbeHeight = 8 * DsScreens.ScreenHeight;

    private VideoCodec(string id, string name, string webCodecs, Guid format, bool hardware, uint bitsPerSecond, uint? profile)
    {
        Id = id;
        Name = name;
        WebCodecs = webCodecs;
        Format = format;
        Hardware = hardware;
        BitsPerSecond = bitsPerSecond;
        Profile = profile;
    }

    /// <summary>
    /// AV1 Main, level 4.1, 8-bit, on the GPU: Windows has no software AV1 encoder. It spends fewer
    /// bits than H.264 for the same picture, so it is given fewer.
    /// </summary>
    // MFVideoFormat_AV1 is the FourCC AV01 (mfapi.h), which the Vortice binding doesn't name.
    public static VideoCodec Av1 { get; } = new(
        "av1", "AV1", "av01.0.09M.08", new Guid("31305641-0000-0010-8000-00aa00389b71"), hardware: true, 6_000_000, profile: null);

    /// <summary>
    /// H.264 High, level 5.1, with Windows' own software encoder, which every PC has.
    /// </summary>
    public static VideoCodec H264 { get; } = new(
        "h264", "H.264", "avc1.640033", VideoFormatGuids.H264, hardware: false, 12_000_000, profile: 100);

    public string Id { get; }

    public string Name { get; }

    /// <summary>The codec string (RFC 6381) a client probes and configures its decoder with.</summary>
    public string WebCodecs { get; }

    public Guid Format { get; }

    public bool Hardware { get; }

    public uint BitsPerSecond { get; }

    /// <summary>The encoder's profile to ask for, or null for its default.</summary>
    public uint? Profile { get; }

    /// <summary>The codecs this PC can encode, best first. Needs Media Foundation started.</summary>
    public static IReadOnlyList<VideoCodec> Available()
    {
        var available = new List<VideoCodec>();
        foreach (var codec in new[] { Av1, H264 })
        {
            if (codec.CreateTransform() is { } transform)
            {
                transform.Dispose();
                available.Add(codec);
            }
        }

        return available;
    }

    /// <summary>A new encoder transform, or null if this PC has none.</summary>
    internal IMFTransform? CreateTransform()
    {
        var output = new RegisterTypeInfo { GuidMajorType = MediaTypeGuids.Video, GuidSubtype = Format };
        MediaFactory.MFTEnumEx(
            TransformCategoryGuids.VideoEncoder, (Hardware ? HardwareTransform : SynchronousTransform) | SortAndFilter,
            null, output, out var activates, out var count);
        try
        {
            IMFTransform? transform = null;
            for (var i = 0; i < count; i++)
            {
                using var activate = new IMFActivate(Marshal.ReadIntPtr(activates, i * IntPtr.Size));
                // The first that starts: a listed hardware encoder can still fail, as when its GPU is busy.
                if (transform is null && activate.ActivateObject<IMFTransform>(out var created).Success)
                {
                    transform = created;
                }
            }

            return transform;
        }
        finally
        {
            Marshal.FreeCoTaskMem(activates);
        }
    }
}
