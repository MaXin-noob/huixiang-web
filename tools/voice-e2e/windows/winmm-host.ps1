param(
    [ValidateSet('inspect', 'play')]
    [string]$Action = 'inspect',
    [int]$DeviceId = -1,
    [string]$ExpectedName = '',
    [string]$File = '',
    [int]$DurationMs = 0
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)

Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

public sealed class HuiXiangDeviceInfo
{
    public int id;
    public string name;
    public int channels;
    public uint formats;
    public uint support;
}

public sealed class HuiXiangPlayResult
{
    public bool ok;
    public long startedAt;
    public long endedAt;
    public int code;
    public string error;
}

public static class HuiXiangWinMM
{
    private const uint MMSYSERR_NOERROR = 0;
    private const uint WHDR_DONE = 0x00000001;
    private const ushort WAVE_FORMAT_PCM = 1;

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    public struct WAVEOUTCAPSW
    {
        public ushort wMid;
        public ushort wPid;
        public uint vDriverVersion;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)]
        public string szPname;
        public uint dwFormats;
        public ushort wChannels;
        public ushort wReserved1;
        public uint dwSupport;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct WAVEFORMATEX
    {
        public ushort wFormatTag;
        public ushort nChannels;
        public uint nSamplesPerSec;
        public uint nAvgBytesPerSec;
        public ushort nBlockAlign;
        public ushort wBitsPerSample;
        public ushort cbSize;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct WAVEHDR
    {
        public IntPtr lpData;
        public uint dwBufferLength;
        public uint dwBytesRecorded;
        public IntPtr dwUser;
        public uint dwFlags;
        public uint dwLoops;
        public IntPtr lpNext;
        public IntPtr reserved;
    }

    private sealed class WinMmException : Exception
    {
        public readonly uint Code;

        public WinMmException(string stage, uint code)
            : base(stage + " failed: " + ErrorText(code) + " (" + code + ")")
        {
            Code = code;
        }
    }

    [DllImport("winmm.dll")]
    private static extern uint waveOutGetNumDevs();

    [DllImport("winmm.dll", CharSet = CharSet.Unicode)]
    private static extern uint waveOutGetDevCapsW(UIntPtr uDeviceID, out WAVEOUTCAPSW pwoc, uint cbwoc);

    [DllImport("winmm.dll", CharSet = CharSet.Unicode)]
    private static extern uint waveOutOpen(out IntPtr phwo, UIntPtr uDeviceID, ref WAVEFORMATEX pwfx, IntPtr dwCallback, IntPtr dwInstance, uint fdwOpen);

    [DllImport("winmm.dll")]
    private static extern uint waveOutPrepareHeader(IntPtr hwo, IntPtr pwh, uint cbwh);

    [DllImport("winmm.dll")]
    private static extern uint waveOutWrite(IntPtr hwo, IntPtr pwh, uint cbwh);

    [DllImport("winmm.dll")]
    private static extern uint waveOutUnprepareHeader(IntPtr hwo, IntPtr pwh, uint cbwh);

    [DllImport("winmm.dll")]
    private static extern uint waveOutReset(IntPtr hwo);

    [DllImport("winmm.dll")]
    private static extern uint waveOutClose(IntPtr hwo);

    [DllImport("winmm.dll", CharSet = CharSet.Unicode)]
    private static extern uint waveOutGetErrorTextW(uint mmrError, StringBuilder pszText, uint cchText);

    private static string ErrorText(uint code)
    {
        try
        {
            StringBuilder text = new StringBuilder(256);
            if (waveOutGetErrorTextW(code, text, (uint)text.Capacity) == MMSYSERR_NOERROR)
            {
                return text.ToString();
            }
        }
        catch
        {
        }
        return "winmm error";
    }

    private static long NowMs()
    {
        return DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
    }

    private static bool IsAllowedEndpointName(string name)
    {
        string trimmed = (name == null ? "" : name).TrimStart();
        string[] prefixes = new string[]
        {
            "Voicemeeter Input",
            "Voicemeeter VAIO Input",
            "Voicemeeter Aux Input",
            "Voicemeeter Aux VAIO Input"
        };
        for (int index = 0; index < prefixes.Length; index += 1)
        {
            string prefix = prefixes[index];
            if (!trimmed.StartsWith(prefix, StringComparison.OrdinalIgnoreCase))
            {
                continue;
            }
            int next = prefix.Length;
            while (next < trimmed.Length && char.IsWhiteSpace(trimmed[next]))
            {
                next += 1;
            }
            if (next == trimmed.Length || trimmed[next] == '(')
            {
                return true;
            }
        }
        return false;
    }

    public static HuiXiangDeviceInfo[] Enumerate()
    {
        uint count = waveOutGetNumDevs();
        List<HuiXiangDeviceInfo> devices = new List<HuiXiangDeviceInfo>();
        for (uint index = 0; index < count; index += 1)
        {
            WAVEOUTCAPSW caps;
            uint result = waveOutGetDevCapsW(new UIntPtr(index), out caps, (uint)Marshal.SizeOf(typeof(WAVEOUTCAPSW)));
            if (result != MMSYSERR_NOERROR)
            {
                continue;
            }
            HuiXiangDeviceInfo info = new HuiXiangDeviceInfo();
            info.id = (int)index;
            info.name = caps.szPname == null ? "" : caps.szPname;
            info.channels = caps.wChannels;
            info.formats = caps.dwFormats;
            info.support = caps.dwSupport;
            devices.Add(info);
        }
        return devices.ToArray();
    }

    private static ushort U16(byte[] data, int offset)
    {
        return (ushort)(data[offset] | (data[offset + 1] << 8));
    }

    private static uint U32(byte[] data, int offset)
    {
        return (uint)(data[offset] | (data[offset + 1] << 8) | (data[offset + 2] << 16) | (data[offset + 3] << 24));
    }

    private static byte[] ReadPcm16Mono48k(byte[] wav, out string error)
    {
        error = "";
        if (wav.Length < 44 || Encoding.ASCII.GetString(wav, 0, 4) != "RIFF" || Encoding.ASCII.GetString(wav, 8, 4) != "WAVE")
        {
            error = "invalid WAV header";
            return null;
        }

        int offset = 12;
        bool hasFormat = false;
        bool hasData = false;
        int dataOffset = 0;
        int dataSize = 0;
        while (offset + 8 <= wav.Length)
        {
            string id = Encoding.ASCII.GetString(wav, offset, 4);
            uint size = U32(wav, offset + 4);
            long startLong = (long)offset + 8L;
            long endLong = startLong + size;
            if (endLong > wav.Length)
            {
                error = "WAV chunk exceeds file size";
                return null;
            }
            int start = (int)startLong;
            if (id == "fmt ")
            {
                if (size < 16)
                {
                    error = "fmt chunk is too short";
                    return null;
                }
                ushort formatTag = U16(wav, start);
                ushort channels = U16(wav, start + 2);
                uint sampleRate = U32(wav, start + 4);
                uint byteRate = U32(wav, start + 8);
                ushort blockAlign = U16(wav, start + 12);
                ushort bits = U16(wav, start + 14);
                if (formatTag != WAVE_FORMAT_PCM || channels != 1 || sampleRate != 48000 || byteRate != 96000 || blockAlign != 2 || bits != 16)
                {
                    error = "only 48 kHz 16-bit mono PCM WAV is supported";
                    return null;
                }
                hasFormat = true;
            }
            else if (id == "data" && !hasData)
            {
                dataOffset = start;
                dataSize = (int)size;
                hasData = true;
            }
            offset = (int)(endLong + (long)(size & 1U));
        }

        if (!hasFormat || !hasData || dataSize <= 0 || (dataSize & 1) != 0)
        {
            error = "WAV has no complete PCM data";
            return null;
        }
        byte[] pcm = new byte[dataSize];
        Buffer.BlockCopy(wav, dataOffset, pcm, 0, dataSize);
        return pcm;
    }

    public static HuiXiangPlayResult Play(int deviceId, string expectedName, string filePath, int expectedDurationMs)
    {
        HuiXiangPlayResult result = new HuiXiangPlayResult();
        IntPtr handle = IntPtr.Zero;
        IntPtr dataPointer = IntPtr.Zero;
        IntPtr headerPointer = IntPtr.Zero;
        bool prepared = false;
        bool queued = false;

        try
        {
            uint count = waveOutGetNumDevs();
            if (deviceId < 0 || (uint)deviceId >= count)
            {
                result.error = "requested waveOut endpoint does not exist";
                return result;
            }

            WAVEOUTCAPSW caps;
            uint capResult = waveOutGetDevCapsW(new UIntPtr((uint)deviceId), out caps, (uint)Marshal.SizeOf(typeof(WAVEOUTCAPSW)));
            if (capResult != MMSYSERR_NOERROR)
            {
                throw new WinMmException("waveOutGetDevCapsW", capResult);
            }
            string actualName = caps.szPname == null ? "" : caps.szPname;
            if (!string.Equals(actualName, expectedName, StringComparison.OrdinalIgnoreCase))
            {
                result.error = "waveOut endpoint name changed before playback";
                return result;
            }
            if (!IsAllowedEndpointName(actualName))
            {
                result.error = "endpoint is not an allowed Voicemeeter virtual input";
                return result;
            }

            byte[] wav = File.ReadAllBytes(filePath);
            string parseError;
            byte[] pcm = ReadPcm16Mono48k(wav, out parseError);
            if (pcm == null)
            {
                result.error = parseError;
                return result;
            }

            WAVEFORMATEX format = new WAVEFORMATEX();
            format.wFormatTag = WAVE_FORMAT_PCM;
            format.nChannels = 1;
            format.nSamplesPerSec = 48000;
            format.nAvgBytesPerSec = 96000;
            format.nBlockAlign = 2;
            format.wBitsPerSample = 16;
            format.cbSize = 0;

            uint openResult = waveOutOpen(out handle, new UIntPtr((uint)deviceId), ref format, IntPtr.Zero, IntPtr.Zero, 0);
            if (openResult != MMSYSERR_NOERROR)
            {
                throw new WinMmException("waveOutOpen", openResult);
            }

            dataPointer = Marshal.AllocHGlobal(pcm.Length);
            Marshal.Copy(pcm, 0, dataPointer, pcm.Length);
            WAVEHDR header = new WAVEHDR();
            header.lpData = dataPointer;
            header.dwBufferLength = (uint)pcm.Length;
            int headerSize = Marshal.SizeOf(typeof(WAVEHDR));
            headerPointer = Marshal.AllocHGlobal(headerSize);
            Marshal.StructureToPtr(header, headerPointer, false);

            uint prepareResult = waveOutPrepareHeader(handle, headerPointer, (uint)headerSize);
            if (prepareResult != MMSYSERR_NOERROR)
            {
                throw new WinMmException("waveOutPrepareHeader", prepareResult);
            }
            prepared = true;

            result.startedAt = NowMs();
            queued = true;
            uint writeResult = waveOutWrite(handle, headerPointer, (uint)headerSize);
            if (writeResult != MMSYSERR_NOERROR)
            {
                throw new WinMmException("waveOutWrite", writeResult);
            }
            Console.Out.WriteLine("HUIXIANG_WAVE_STARTED " + result.startedAt);
            Console.Out.Flush();

            long actualDuration = (long)Math.Ceiling(pcm.Length / 96000.0);
            long duration = Math.Max((long)expectedDurationMs, actualDuration);
            long limit = Math.Max(10000L, duration + 8000L);
            Stopwatch elapsed = Stopwatch.StartNew();
            bool done = false;
            while (elapsed.ElapsedMilliseconds < limit)
            {
                WAVEHDR current = (WAVEHDR)Marshal.PtrToStructure(headerPointer, typeof(WAVEHDR));
                if ((current.dwFlags & WHDR_DONE) != 0)
                {
                    done = true;
                    break;
                }
                Thread.Sleep(5);
            }
            if (!done)
            {
                result.error = "waveOut playback timed out and was stopped";
                queueReset(handle);
                queued = false;
                return result;
            }

            result.endedAt = NowMs();
            result.ok = true;
            return result;
        }
        catch (WinMmException error)
        {
            result.code = unchecked((int)error.Code);
            result.error = error.Message;
            return result;
        }
        catch (Exception error)
        {
            result.code = error.HResult;
            result.error = error.Message;
            return result;
        }
        finally
        {
            if (handle != IntPtr.Zero)
            {
                if (queued)
                {
                    queueReset(handle);
                }
                if (prepared && headerPointer != IntPtr.Zero)
                {
                    for (int attempt = 0; attempt < 20; attempt += 1)
                    {
                        uint unprepareResult = waveOutUnprepareHeader(handle, headerPointer, (uint)Marshal.SizeOf(typeof(WAVEHDR)));
                        if (unprepareResult != 33U)
                        {
                            break;
                        }
                        Thread.Sleep(5);
                    }
                }
                waveOutClose(handle);
            }
            if (headerPointer != IntPtr.Zero)
            {
                Marshal.FreeHGlobal(headerPointer);
            }
            if (dataPointer != IntPtr.Zero)
            {
                Marshal.FreeHGlobal(dataPointer);
            }
        }
    }

    private static void queueReset(IntPtr handle)
    {
        try
        {
            waveOutReset(handle);
        }
        catch
        {
        }
    }
}
'@

try
{
    if ($Action -eq 'inspect')
    {
        $devices = @()
        foreach ($device in [HuiXiangWinMM]::Enumerate())
        {
            $devices += [ordered]@{
                id       = [int]$device.id
                name     = [string]$device.name
                channels = [int]$device.channels
                formats  = [uint32]$device.formats
                support  = [uint32]$device.support
            }
        }
        [ordered]@{
            ok      = $true
            devices = @($devices)
        } | ConvertTo-Json -Compress -Depth 6
        exit 0
    }

    if ([string]::IsNullOrWhiteSpace($File))
    {
        throw 'missing File parameter'
    }
    $result = [HuiXiangWinMM]::Play($DeviceId, $ExpectedName, $File, $DurationMs)
    [ordered]@{
        ok        = [bool]$result.ok
        startedAt = [long]$result.startedAt
        endedAt   = [long]$result.endedAt
        code      = [int]$result.code
        error     = [string]$result.error
    } | ConvertTo-Json -Compress -Depth 4
    if ($result.ok)
    {
        exit 0
    }
    exit 1
}
catch
{
    [ordered]@{
        ok        = $false
        startedAt = [long]0
        endedAt   = [long]0
        code      = -1
        error     = [string]$_.Exception.Message
    } | ConvertTo-Json -Compress -Depth 4
    exit 1
}
