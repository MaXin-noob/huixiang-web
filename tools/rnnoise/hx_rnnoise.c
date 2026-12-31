/*
 * 回响 RNNoise 适配层：把 xiph/rnnoise 的 C API 收窄成稳定的最小接口，
 * 供 AudioWorklet 中的 WebAssembly 实例调用。
 *
 * 一个句柄对应一条麦克风会话；JS 侧负责帧适配、缩放与生命周期。
 * 这里只做句柄校验、输入输出缓冲和内存管理。
 */

#include <stdint.h>
#include <stdlib.h>
#include <string.h>

#include "rnnoise.h"

#define HX_ABI_VERSION 1u
#define HX_MAGIC 0x4858524Eu /* "HXRN" */
#define HX_FRAME 480

typedef struct HxHandle {
  uint32_t magic;
  DenoiseState *st;
  float input[HX_FRAME];
  float output[HX_FRAME];
} HxHandle;

#ifdef __wasm__
#define HX_EXPORT(name) __attribute__((export_name(name)))
#else
#define HX_EXPORT(name)
#endif

HX_EXPORT("hx_abi_version") uint32_t hx_abi_version(void) {
  return HX_ABI_VERSION;
}

HX_EXPORT("hx_frame_size") uint32_t hx_frame_size(void) {
  return (uint32_t)rnnoise_get_frame_size();
}

HX_EXPORT("hx_create") HxHandle *hx_create(void) {
  if (rnnoise_get_frame_size() != HX_FRAME) return NULL;
  HxHandle *h = (HxHandle *)calloc(1, sizeof(HxHandle));
  if (!h) return NULL;
  h->st = rnnoise_create(NULL);
  if (!h->st) {
    free(h);
    return NULL;
  }
  h->magic = HX_MAGIC;
  return h;
}

HX_EXPORT("hx_destroy") void hx_destroy(HxHandle *h) {
  if (!h) return;
  if (h->magic != HX_MAGIC) return;
  h->magic = 0;
  if (h->st) {
    rnnoise_destroy(h->st);
    h->st = NULL;
  }
  free(h);
}

HX_EXPORT("hx_input_ptr") uint32_t hx_input_ptr(HxHandle *h) {
  if (!h || h->magic != HX_MAGIC) return 0;
  return (uint32_t)(uintptr_t)&h->input[0];
}

HX_EXPORT("hx_output_ptr") uint32_t hx_output_ptr(HxHandle *h) {
  if (!h || h->magic != HX_MAGIC) return 0;
  return (uint32_t)(uintptr_t)&h->output[0];
}

/*
 * 返回语音概率（>= 0）；错误返回 -1，便于与概率 0 区分。
 * 输出写入句柄内的 output 区，调用方在调用前已把输入放进 input 区。
 */
HX_EXPORT("hx_process") float hx_process(HxHandle *h) {
  if (!h || h->magic != HX_MAGIC || !h->st) return -1.0f;
  return rnnoise_process_frame(h->st, h->output, h->input);
}

/*
 * 清空历史并重置模型状态。返回 0 表示成功，-1 表示句柄无效或重置失败。
 */
HX_EXPORT("hx_reset") int32_t hx_reset(HxHandle *h) {
  if (!h || h->magic != HX_MAGIC || !h->st) return -1;
  int ret = rnnoise_init(h->st, NULL);
  if (ret != 0) return -1;
  memset(h->input, 0, sizeof(h->input));
  memset(h->output, 0, sizeof(h->output));
  return 0;
}

