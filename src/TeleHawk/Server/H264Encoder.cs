using System.IO;
using System.Runtime.InteropServices;
using Vortice.MediaFoundation;

namespace TeleHawk.Server;

/// <summary>One encoded frame: an Annex B access unit.</summary>
internal sealed record EncodedFrame(byte[] Data, bool KeyFrame);

/// <summary>
/// H.264 through Windows' own encoder, a Media Foundation transform, with the Vortice binding that
/// BizHawk ships. Low latency, so that each frame comes out as soon as it goes in.
/// </summary>
internal sealed class H264Encoder : IDisposable
{
    // The DS runs at 59.8 frames a second. The encoder only uses this to budget bits per frame.
    private const int FramesPerSecond = 60;
    private const long FrameDuration = 10_000_000 / FramesPerSecond;

    // Ample for two small screens on a home network, so that text stays crisp.
    private const uint BitsPerSecond = 12_000_000;

    // From mfapi.h, mfobjects.h and codecapi.h.
    private const uint SynchronousTransform = 0x1;
    private const uint SortAndFilter = 0x40;
    private const uint ProgressiveFrames = 2;
    private const uint HighProfile = 100;
    private const uint Bt709Matrix = 1;
    private const uint Bt709Primaries = 2;
    private const uint Bt709Transfer = 5;
    private const uint LimitedRange = 2;
    private static readonly Guid YuvMatrix = new("3e23d450-2c75-4d25-a00e-b91670d12327");
    private static readonly Guid VideoPrimaries = new("dbfbe4d7-0740-4ee0-8192-850ab0e21935");
    private static readonly Guid TransferFunction = new("5fb0fce9-be5c-4935-a811-ec838f8eed93");
    private static readonly Guid NominalRange = new("c21b8ee5-b956-4071-8daf-325edf5cab11");

    private readonly IMFTransform _transform;
    private readonly int _width;
    private readonly int _height;
    private readonly byte[] _nv12;
    private long _time;

    /// <param name="width">Even.</param>
    /// <param name="height">Even.</param>
    public H264Encoder(int width, int height)
    {
        _width = width;
        _height = height;
        _nv12 = new byte[width * height * 3 / 2];
        _transform = CreateTransform();
        try
        {
            _transform.Attributes.Set(SinkWriterAttributeKeys.LowLatency, 1u);
            // An encoder takes its output type first: the input types it offers depend on it.
            using (var output = VideoType(VideoFormatGuids.H264))
            {
                output.Set(MediaTypeAttributeKeys.AvgBitrate, BitsPerSecond);
                output.Set(MediaTypeAttributeKeys.Mpeg2Profile, HighProfile);
                _transform.SetOutputType(0, output, 0);
            }

            using (var input = VideoType(VideoFormatGuids.NV12))
            {
                _transform.SetInputType(0, input, 0);
            }

            _transform.ProcessMessage(TMessageType.MessageNotifyBeginStreaming, default);
            _transform.ProcessMessage(TMessageType.MessageNotifyStartOfStream, default);
        }
        catch
        {
            _transform.Dispose();
            throw;
        }
    }

    /// <summary>
    /// The limited-range BT.709 that <see cref="ConvertToNv12"/> produces, as WebCodecs names it. The
    /// stream says the same, and a decoder that reads neither assumes it too.
    /// </summary>
    public static object ColorSpace { get; } =
        new { primaries = "bt709", transfer = "bt709", matrix = "bt709", fullRange = false };

    /// <param name="pixels">0xAARRGGBB, row by row, at the encoder's size.</param>
    /// <returns>The frame, or null if the encoder is holding it back.</returns>
    public EncodedFrame? Encode(int[] pixels)
    {
        ConvertToNv12(pixels);

        using (var sample = MediaFactory.MFCreateSample())
        using (var buffer = MediaFactory.MFCreateMemoryBuffer(_nv12.Length))
        {
            buffer.Lock(out var address, out _, out _);
            Marshal.Copy(_nv12, 0, address, _nv12.Length);
            buffer.Unlock();
            buffer.CurrentLength = _nv12.Length;
            sample.AddBuffer(buffer);
            sample.SampleTime = _time;
            sample.SampleDuration = FrameDuration;
            _transform.ProcessInput(0, sample, 0);
        }

        _time += FrameDuration;
        return Drain();
    }

    public void Dispose() => _transform.Dispose();

    private static IMFTransform CreateTransform()
    {
        var input = new RegisterTypeInfo { GuidMajorType = MediaTypeGuids.Video, GuidSubtype = VideoFormatGuids.NV12 };
        var output = new RegisterTypeInfo { GuidMajorType = MediaTypeGuids.Video, GuidSubtype = VideoFormatGuids.H264 };
        MediaFactory.MFTEnumEx(
            TransformCategoryGuids.VideoEncoder, SynchronousTransform | SortAndFilter, input, output,
            out var activates, out var count);
        try
        {
            if (count == 0)
            {
                throw new InvalidOperationException("Windows has no H.264 encoder.");
            }

            using var first = new IMFActivate(Marshal.ReadIntPtr(activates));
            var transform = first.ActivateObject<IMFTransform>();
            for (var i = 1; i < count; i++)
            {
                Marshal.Release(Marshal.ReadIntPtr(activates, i * IntPtr.Size));
            }

            return transform;
        }
        finally
        {
            Marshal.FreeCoTaskMem(activates);
        }
    }

    private IMFMediaType VideoType(Guid format)
    {
        var type = MediaFactory.MFCreateMediaType();
        type.Set(MediaTypeAttributeKeys.MajorType, MediaTypeGuids.Video);
        type.Set(MediaTypeAttributeKeys.Subtype, format);
        type.Set(MediaTypeAttributeKeys.FrameSize, ((ulong)_width << 32) | (uint)_height);
        type.Set(MediaTypeAttributeKeys.FrameRate, ((ulong)FramesPerSecond << 32) | 1);
        type.Set(MediaTypeAttributeKeys.InterlaceMode, ProgressiveFrames);
        type.Set(MediaTypeAttributeKeys.PixelAspectRatio, (1UL << 32) | 1);
        type.Set(YuvMatrix, Bt709Matrix);
        type.Set(VideoPrimaries, Bt709Primaries);
        type.Set(TransferFunction, Bt709Transfer);
        type.Set(NominalRange, LimitedRange);
        return type;
    }

    private EncodedFrame? Drain()
    {
        var size = Math.Max(_transform.GetOutputStreamInfo(0).Size, _nv12.Length);
        using var data = new MemoryStream();
        var keyFrame = false;
        while (true)
        {
            using var sample = MediaFactory.MFCreateSample();
            using var buffer = MediaFactory.MFCreateMemoryBuffer(size);
            sample.AddBuffer(buffer);

            // The transform writes into our sample. The one the struct hands back is the same object,
            // without a reference of its own, so only ours is disposed.
            var output = new OutputDataBuffer { StreamID = 0, Sample = sample };
            var result = _transform.ProcessOutput(ProcessOutputFlags.None, 1, ref output, out _);
            output.Events?.Dispose();
            if (result.Code == ResultCode.TransformNeedMoreInput.Code)
            {
                break;
            }

            result.CheckError();
            buffer.Lock(out var address, out _, out var length);
            var chunk = new byte[length];
            Marshal.Copy(address, chunk, 0, length);
            buffer.Unlock();
            data.Write(chunk, 0, length);
            keyFrame |= sample.GetUInt32(SampleAttributeKeys.CleanPoint, out var clean).Success && clean != 0;
        }

        return data.Length == 0 ? null : new EncodedFrame(data.ToArray(), keyFrame);
    }

    // BT.709, limited range, with each chroma sample the mean of its 2x2 block. The integer weights are
    // ITU-R BT.709's, scaled by 256.
    private void ConvertToNv12(int[] pixels)
    {
        var chroma = _width * _height;
        for (var y = 0; y < _height; y += 2)
        {
            for (var x = 0; x < _width; x += 2)
            {
                var red = 0;
                var green = 0;
                var blue = 0;
                for (var i = 0; i < 4; i++)
                {
                    var at = ((y + (i >> 1)) * _width) + x + (i & 1);
                    var pixel = pixels[at];
                    var r = (pixel >> 16) & 0xFF;
                    var g = (pixel >> 8) & 0xFF;
                    var b = pixel & 0xFF;
                    _nv12[at] = (byte)((((47 * r) + (157 * g) + (16 * b) + 128) >> 8) + 16);
                    red += r;
                    green += g;
                    blue += b;
                }

                red = (red + 2) / 4;
                green = (green + 2) / 4;
                blue = (blue + 2) / 4;
                _nv12[chroma++] = (byte)((((-26 * red) - (86 * green) + (112 * blue) + 128) >> 8) + 128);
                _nv12[chroma++] = (byte)((((112 * red) - (102 * green) - (10 * blue) + 128) >> 8) + 128);
            }
        }
    }
}
