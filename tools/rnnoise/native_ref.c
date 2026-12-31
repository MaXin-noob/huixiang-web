/*
 * 同版本原生对照程序：使用与 rnnoise-worklet.js 完全相同的 480 点适配器、
 * 缩放（*32768 / /32768）与限幅规则，把同一段 f32 输入处理成 f32 输出。
 *
 * 用法: native_ref.exe input.f32 output.f32 [stats.json]
 */

#include <math.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "rnnoise.h"

#define FRAME 480

static float clampf(float v, float lo, float hi) {
  if (!isfinite(v)) return 0.0f;
  if (v < lo) return lo;
  if (v > hi) return hi;
  return v;
}

int main(int argc, char **argv) {
  if (argc < 3) {
    fprintf(stderr, "usage: native_ref input.f32 output.f32 [stats.json]\n");
    return 2;
  }
  FILE *in = fopen(argv[1], "rb");
  if (!in) {
    fprintf(stderr, "cannot open input\n");
    return 2;
  }
  FILE *out = fopen(argv[2], "wb");
  if (!out) {
    fprintf(stderr, "cannot open output\n");
    fclose(in);
    return 2;
  }
  DenoiseState *st = rnnoise_create(NULL);
  if (!st) {
    fprintf(stderr, "rnnoise_create failed\n");
    fclose(in);
    fclose(out);
    return 2;
  }
  if (rnnoise_get_frame_size() != FRAME) {
    fprintf(stderr, "unexpected frame size %d\n", rnnoise_get_frame_size());
    rnnoise_destroy(st);
    fclose(in);
    fclose(out);
    return 2;
  }

  float input[FRAME];
  float ready[FRAME];
  float model_out[FRAME];
  memset(input, 0, sizeof(input));
  memset(ready, 0, sizeof(ready));
  int position = 0;
  long frames = 0;
  long samples = 0;
  double in_sum = 0.0, out_sum = 0.0;
  double in_sum_tail = 0.0, out_sum_tail = 0.0;
  long tail = 0;
  double in_peak = 0.0, out_peak = 0.0;
  long non_finite = 0;

  float buf[1024];
  size_t got;
  while ((got = fread(buf, sizeof(float), 1024, in)) > 0) {
    for (size_t i = 0; i < got; i++) {
      float s = buf[i];
      float y = ready[position];
      if (!isfinite(s)) s = 0.0f;
      samples++;
      double si = fabs((double)y);
      if (si > out_peak) out_peak = si;
      out_sum += (double)y * (double)y;
      if (samples > FRAME) {
        out_sum_tail += (double)y * (double)y;
        in_sum_tail += (double)s * (double)s;
        tail++;
      }
      in_sum += (double)s * (double)s;
      double sa = fabs((double)s);
      if (sa > in_peak) in_peak = sa;
      fwrite(&y, sizeof(float), 1, out);

      float scaled = clampf(s * 32768.0f, -32768.0f, 32767.0f);
      input[position] = scaled;
      position++;
      if (position == FRAME) {
        float prob = rnnoise_process_frame(st, model_out, input);
        if (!isfinite(prob) || prob < 0.0f) {
          fprintf(stderr, "model failed at frame %ld\n", frames);
          rnnoise_destroy(st);
          fclose(in);
          fclose(out);
          return 3;
        }
        for (int k = 0; k < FRAME; k++) {
          float v = model_out[k] / 32768.0f;
          if (!isfinite(v)) {
            non_finite++;
            v = 0.0f;
          }
          v = clampf(v, -1.0f, 1.0f);
          ready[k] = v;
        }
        position = 0;
        frames++;
      }
    }
  }

  rnnoise_destroy(st);
  fclose(in);
  fclose(out);
  if (argc >= 4) {
    FILE *sf = fopen(argv[3], "wb");
    if (sf) {
      double in_rms = samples ? sqrt(in_sum / (double)samples) : 0.0;
      double out_rms = samples ? sqrt(out_sum / (double)samples) : 0.0;
      double in_rms_tail = tail ? sqrt(in_sum_tail / (double)tail) : 0.0;
      double out_rms_tail = tail ? sqrt(out_sum_tail / (double)tail) : 0.0;
      fprintf(sf,
              "{\"samples\":%ld,\"frames\":%ld,\"inputPeak\":%.10g,\"outputPeak\":%.10g,"
              "\"inputRms\":%.10g,\"outputRms\":%.10g,\"inputRmsAfter480\":%.10g,"
              "\"outputRmsAfter480\":%.10g,\"nonFinite\":%ld}\n",
              samples, frames, in_peak, out_peak, in_rms, out_rms, in_rms_tail, out_rms_tail,
              non_finite);
      fclose(sf);
    }
  }
  return 0;
}
