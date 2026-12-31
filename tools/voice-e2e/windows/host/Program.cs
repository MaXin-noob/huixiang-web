using System.Globalization;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json;

internal static class Program
{
    private static readonly JsonSerializerOptions Json = new() { IncludeFields = true };

    [STAThread]
    private static int Main(string[] args)
    {
        Console.OutputEncoding = new UTF8Encoding(false);
        try
        {
            if (!OperatingSystem.IsWindows()) throw new PlatformNotSupportedException("Windows only");
            if (args.Length == 1 && args[0] == "inspect")
                return Write(new { ok = true, devices = HuiXiangWinMM.Enumerate() }, true);
            if (args.Length == 9 && args[0] == "play")
            {
                var options = new Dictionary<string, string>();
                for (int i = 1; i < args.Length; i += 2) options.Add(args[i], args[i + 1]);
                var result = HuiXiangWinMM.Play(int.Parse(options["-DeviceId"], CultureInfo.InvariantCulture),
                    options["-ExpectedName"], options["-File"], int.Parse(options["-DurationMs"], CultureInfo.InvariantCulture));
                return Write(result, result.ok);
            }
            if (args.Length == 1 && args[0] == "list") return Sapi(false, "");
            if (args.Length == 3 && args[0] == "synth" && args[1] == "-JobFile") return Sapi(true, args[2]);
            throw new ArgumentException("Invalid VoiceHost command");
        }
        catch (Exception ex)
        {
            Console.Error.WriteLine(ex);
            return Write(new { ok = false, error = ex.Message, code = -1, voices = Array.Empty<object>(), generated = 0 }, false);
        }
    }

    private static int Write(object payload, bool ok)
    {
        Console.WriteLine(JsonSerializer.Serialize(payload, Json));
        return ok ? 0 : 1;
    }

    private static dynamic Com(string id) => Activator.CreateInstance(Type.GetTypeFromProgID(id, throwOnError: true)!);

    private static int Sapi(bool synth, string jobFile)
    {
        dynamic voice = Com("SAPI.SpVoice");
        dynamic tokens = voice.GetVoices("", "");
        var items = new List<object>();
        for (int i = 0; i < (int)tokens.Count; i++)
        {
            dynamic token = tokens.Item(i);
            string language = ((string)token.GetAttribute("Language")).Split(';')[0];
            string culture = CultureInfo.GetCultureInfo(int.Parse(language, NumberStyles.HexNumber, CultureInfo.InvariantCulture)).Name;
            items.Add(new { index = i, name = (string)token.GetDescription(0), culture });
        }
        if (!synth) return Write(new { ok = true, voices = items }, true);

        int generated = 0;
        using var json = JsonDocument.Parse(File.ReadAllText(jobFile));
        foreach (var job in json.RootElement.EnumerateArray())
        {
            int index = job.GetProperty("voiceIndex").GetInt32();
            if (index < 0 || index >= (int)tokens.Count) throw new ArgumentException("Invalid local voice index");
            string output = job.GetProperty("output").GetString()!;
            if (!Path.IsPathFullyQualified(output) || File.Exists(output)) throw new IOException("Refusing to overwrite or use relative output: " + output);
            string temporary = Path.Combine(Path.GetDirectoryName(output)!, Guid.NewGuid().ToString("N") + ".wav");
            dynamic stream = Com("SAPI.SpFileStream");
            try
            {
                // SAPI SAFT48kHz16BitMono; file-only output, never the default speaker.
                stream.Format.Type = 38;
                stream.Open(temporary, 3, false);
                try
                {
                    voice.AllowAudioOutputFormatChangesOnNextSet = false;
                    voice.AudioOutputStream = stream;
                    voice.Voice = tokens.Item(index);
                    voice.Rate = job.GetProperty("rate").GetInt32();
                    voice.Volume = job.GetProperty("volume").GetInt32();
                    voice.Speak(job.GetProperty("text").GetString(), 16);
                }
                finally { stream.Close(); }
                File.Move(temporary, output, false);
                generated++;
            }
            finally
            {
                Marshal.FinalReleaseComObject(stream);
                if (File.Exists(temporary)) File.Delete(temporary);
            }
        }
        return Write(new { ok = true, generated }, true);
    }
}
