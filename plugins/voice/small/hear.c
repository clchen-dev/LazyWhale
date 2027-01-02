// The program of LazyWhale's built-in recognizer: TinyASR (github.com/dkaraush/tinyasr) on one recording.
//   hear <model> <voice model> <language> <words to expect> <16 kHz mono 16-bit wav, 44-byte header>
// It prints what it hears as JSON lists of {"text", "start", "end", "join"}, one list a line; "join": no space before it.
// scripts/voice-small.sh builds it; plugins/voice/src/small.ts runs it.
#include "tinyasr.h"
#include <stdio.h>
#include <stdlib.h>
#include <sys/sysctl.h>

// The fast cores only: a slow one holds the others up.
static uint32_t cores(void) {
  int n = 0; size_t size = sizeof n;
  if (sysctlbyname("hw.perflevel0.physicalcpu", &n, &size, NULL, 0) && sysctlbyname("hw.physicalcpu", &n, &size, NULL, 0)) n = 2;
  return n < 1 ? 1 : n > 4 ? 4 : (uint32_t)n;
}

int main(int argc, char **argv) {
  char err[512] = "";
  if (argc != 6) { fputs("hear <model> <voice model> <language> <words> <wav>\n", stderr); return 64; }
  FILE *f = fopen(argv[5], "rb");
  if (!f || fseek(f, 44, SEEK_SET)) { fputs("the recording cannot be read\n", stderr); return 1; }
  tinyasr_models *models = tinyasr_load_file(argv[1], argv[2], err, sizeof err);
  if (!models) { fprintf(stderr, "%s\n", err); return 1; }
  tinyasr_set_threads(models, cores());
  tinyasr_file *file = tinyasr_file_new(models, argv[3], 0, err, sizeof err);
  if (!file) { fprintf(stderr, "%s\n", err); return 1; }
  if (*argv[4]) tinyasr_file_set_context(file, NULL, argv[4], NULL, 0);
  static int16_t in[16000]; static float pcm[16000];
  for (size_t n; (n = fread(in, 2, 16000, f)) > 0;) {
    for (size_t i = 0; i < n; i++) pcm[i] = in[i] / 32768.f;
    tinyasr_file_push(file, pcm, n);
  }
  fclose(f);
  tinyasr_file_finish(file);
  for (const char *heard; (heard = tinyasr_file_next(file));) puts(heard);
  tinyasr_file_free(file);
  tinyasr_free(models);
  return 0;
}
