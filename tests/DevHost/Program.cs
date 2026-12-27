// Usage: DevHost [port] [folder with the built web client] [tone's peak, 0-32767]
// Prints "ready" once listening, then an "input <mask> <touching> <x> <y>" line whenever the input
// changes, and a "speed <speed>" line whenever the client's speed does. Exits when its standard input closes. It is silent unless given a peak: it still sends
// sound, as zeros, so that no test run can ever be heard, whatever device a browser plays into.
using System.Diagnostics;
using System.IO;
using System.Threading;
using TeleHawk.Server;

var port = args.Length > 0 ? int.Parse(args[0]) : Protocol.DefaultPort;
var dist = args.Length > 1 ? args[1] : Path.Combine("src", "web", "dist");
var peak = args.Length > 2 ? short.Parse(args[2]) : (short)0;

using var server = new StreamServer(port, name =>
{
    var file = Path.Combine(dist, name);
    return Path.GetFileName(name) == name && File.Exists(file) ? File.ReadAllBytes(file) : null;
});
server.Start();
Console.WriteLine("ready");

var stop = false;
new Thread(() =>
{
    while (Console.In.ReadLine() is not null)
    {
    }

    stop = true;
}) { IsBackground = true }.Start();

const int Width = DsScreens.ScreenWidth;
const int Height = 2 * DsScreens.ScreenHeight;
var pixels = new int[Width * Height];
var clock = Stopwatch.StartNew();
long frames = 0;
long samplesSent = 0;
var lastInput = "0 False 0 0";
var lastSpeed = PlaybackSpeed.Play;

while (!stop)
{
    Thread.Sleep(1);
    if (clock.Elapsed.TotalSeconds * 60 < frames)
    {
        continue;
    }

    frames++;

    // A red top screen and a blue touch screen, each with a square that moves.
    var square = (int)(frames % (Width - 16));
    for (var y = 0; y < Height; y++)
    {
        var background = y < DsScreens.ScreenHeight ? unchecked((int)0xFFC02020) : unchecked((int)0xFF2030C0);
        var moving = y % DsScreens.ScreenHeight is >= 16 and < 32;
        for (var x = 0; x < Width; x++)
        {
            pixels[(y * Width) + x] = moving && x >= square && x < square + 16 ? -1 : background;
        }
    }

    server.PublishFrame(pixels, Width, Height, new DsScreenSettings(DsLayout.Natural, 0, 0, false));

    // A 440 Hz tone, silent by default, with as many samples as real time calls for.
    var due = (long)(clock.Elapsed.TotalSeconds * Protocol.SampleRate);
    var count = (int)Math.Min(due - samplesSent, Protocol.SampleRate / 10);
    var samples = new short[count * Protocol.Channels];
    for (var i = 0; i < count; i++)
    {
        var value = (short)(Math.Sin((samplesSent + i) * 2 * Math.PI * 440 / Protocol.SampleRate) * peak);
        samples[2 * i] = value;
        samples[(2 * i) + 1] = value;
    }

    samplesSent = due;
    server.PublishAudio(samples, count);

    if (server.Speed != lastSpeed)
    {
        lastSpeed = server.Speed;
        Console.WriteLine($"speed {lastSpeed}");
    }

    var input = server.TakeInput();
    var line = $"{input.Buttons} {input.Touching} {input.TouchX} {input.TouchY}";
    if (line != lastInput)
    {
        lastInput = line;
        Console.WriteLine($"input {line}");
    }
}
