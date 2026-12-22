// CheeseDigg assembler helper (0.10.532). Turns x86 / x64 assembly text into machine code for Cheat Engine table
// "code cave" scripts. It only assembles: it never runs code, never opens a process and never touches files.
// Built on AsmJit + AsmTK (zlib license, sources in work/vendor, licenses shipped in trainer-runtime/licenses).
//
// Protocol (stdin/stdout, one request after another):
//   request : "A <bits 32|64> <base address hex> <text length>\n" followed by exactly <text length> bytes of assembly
//   reply   : "O <hex bytes>\n"   or   "E <message>\n"
#include <asmjit/x86.h>
#include <asmtk/asmtk.h>
#include <cstdio>
#include <cstdlib>
#include <string>
#include <vector>

using namespace asmjit;

static const size_t kMaxText = 256 * 1024, kMaxCode = 64 * 1024;

static bool assemble(int bits, uint64_t base, const std::string& text, std::string& hex, std::string& err) {
  Environment env(bits == 64 ? Arch::kX64 : Arch::kX86);
  CodeHolder code;
  if (code.init(env, base) != Error::kOk) { err = "assembler setup failed"; return false; }
  x86::Assembler a(&code);
  asmtk::AsmParser parser(&a);
  Error e = parser.parse(text.c_str(), text.size());
  if (e != Error::kOk) { err = "could not assemble the script (error " + std::to_string(uint32_t(e)) + ")"; return false; }
  if (code.flatten() != Error::kOk || code.resolve_cross_section_fixups() != Error::kOk) { err = "could not finish the code"; return false; }
  if (code.relocate_to_base(base) != Error::kOk) { err = "a jump target is too far away"; return false; }
  size_t size = code.code_size();
  if (size > kMaxCode) { err = "the script code is too large"; return false; }
  std::vector<uint8_t> buf(size ? size : 1);
  if (size && code.copy_flattened_data(buf.data(), size) != Error::kOk) { err = "could not copy the code"; return false; }
  static const char* d = "0123456789abcdef";
  hex.clear(); hex.reserve(size * 2);
  for (size_t i = 0; i < size; i++) { hex.push_back(d[buf[i] >> 4]); hex.push_back(d[buf[i] & 15]); }
  return true;
}

int main() {
  char line[256];
  while (std::fgets(line, sizeof line, stdin)) {
    int bits = 0; unsigned long long base = 0; size_t len = 0;
    if (std::sscanf(line, "A %d %llx %zu", &bits, &base, &len) != 3 || (bits != 32 && bits != 64) || len > kMaxText) {
      std::printf("E invalid request\n"); std::fflush(stdout); return 1;
    }
    std::string text(len, '\0');
    if (len && std::fread(&text[0], 1, len, stdin) != len) return 1;
    for (char& c : text) if (c == '\r') c = '\n';
    std::string hex, err;
    if (assemble(bits, base, text, hex, err)) std::printf("O %s\n", hex.c_str());
    else std::printf("E %s\n", err.c_str());
    std::fflush(stdout);
  }
  return 0;
}
