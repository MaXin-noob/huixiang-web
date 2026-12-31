param(
    [ValidateSet('list', 'synth')]
    [string]$Action = 'list',
    [string]$JobFile = ''
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Speech

$synthesizer = New-Object System.Speech.Synthesis.SpeechSynthesizer
try
{
    $voices = @($synthesizer.GetInstalledVoices() | Where-Object { $_.Enabled })
    if ($Action -eq 'list')
    {
        $items = @()
        for ($index = 0; $index -lt $voices.Count; $index += 1)
        {
            $items += [ordered]@{
                index   = $index
                name    = [string]$voices[$index].VoiceInfo.Name
                culture = [string]$voices[$index].VoiceInfo.Culture.Name
            }
        }
        [ordered]@{
            ok     = $true
            voices = @($items)
        } | ConvertTo-Json -Compress -Depth 5
        exit 0
    }

    if ([string]::IsNullOrWhiteSpace($JobFile) -or -not (Test-Path -LiteralPath $JobFile -PathType Leaf))
    {
        throw 'missing valid JobFile parameter'
    }

    $jobs = @(Get-Content -LiteralPath $JobFile -Raw -Encoding UTF8 | ConvertFrom-Json)
    $format = [System.Speech.AudioFormat.SpeechAudioFormatInfo]::new(
        48000,
        [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen,
        [System.Speech.AudioFormat.AudioChannel]::Mono
    )

    $generated = 0
    foreach ($job in $jobs)
    {
        $voiceIndex = [int]$job.voiceIndex
        if ($voiceIndex -lt 0 -or $voiceIndex -ge $voices.Count)
        {
            throw "invalid local voice index: $voiceIndex"
        }
        $outputPath = [string]$job.output
        if (Test-Path -LiteralPath $outputPath)
        {
            throw "refusing to overwrite existing file: $outputPath"
        }

        $synthesizer.SelectVoice([string]$voices[$voiceIndex].VoiceInfo.Name)
        $synthesizer.Rate = [int]$job.rate
        $synthesizer.Volume = [int]$job.volume
        $synthesizer.SetOutputToWaveFile($outputPath, $format)
        try
        {
            $synthesizer.Speak([string]$job.text) | Out-Null
        }
        finally
        {
            $synthesizer.SetOutputToNull()
        }
        $generated += 1
    }

    [ordered]@{
        ok        = $true
        generated = $generated
    } | ConvertTo-Json -Compress -Depth 4
    exit 0
}
catch
{
    [ordered]@{
        ok      = $false
        error   = [string]$_.Exception.Message
        voices  = @()
        generated = 0
    } | ConvertTo-Json -Compress -Depth 5
    exit 1
}
finally
{
    $synthesizer.Dispose()
}
