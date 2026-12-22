'use strict';
// Cheat Engine "code cave" scripts (0.10.532). A cave script reserves a little memory near the game code (alloc), puts
// its own instructions there, and replaces a few bytes of game code with a jump into it. This module only READS the
// script and turns Cheat Engine's assembly dialect into plain Intel syntax for the first-party assembler helper
// (trainer-runtime/CeAsm.exe). Nothing is run here. Rules:
//   - numbers are hex unless written #decimal; $hex and 0x are hex; (float)1.5 becomes its 32-bit pattern
//   - names of allocations, labels, aobscan results and defines become {{name}} placeholders; the runtime fills in the
//     real addresses; "module.dll" / "module.dll"+hex become {{@module.dll}}(+0x..)
//   - memory written with a plain number and no size (mov [rcx+10],#5) is a dword, like Cheat Engine
//   - instructions that talk to the system (syscall, int, in/out, hlt, cli/sti, privileged ones) are refused
//   - every other name is refused, so a script can only reach the game code, its own memory and its own labels
const REG = /^(?:[re]?[abcd]x|[abcd][hl]|[re]?(?:si|di|bp|sp)|(?:si|di|bp|sp)l|r(?:[89]|1[0-5])[dwb]?|[c-gs]s|[xy]mm(?:[0-9]|1[0-5])|st(?:[0-7])?|mm[0-7]|rip|eip)$/i;
const WORD = /^(?:byte|word|dword|qword|tword|oword|xmmword|ymmword|ptr|short|near|far)$/i;
const BAD = /^(?:syscall|sysenter|sysexit|sysret|int|int1|into|in|insb|insw|insd|out|outsb|outsw|outsd|hlt|cli|sti|lgdt|lidt|lldt|ltr|lmsw|clts|wrmsr|rdmsr|invd|wbinvd|invlpg|swapgs|iret|iretd|iretq|rsm|vmcall|vmlaunch|vmresume|vmxoff|vmxon|xsetbv|wrfsbase|wrgsbase|ud2)$/i;
const IMM_SIZE = /^(?:mov|add|sub|cmp|and|or|xor|test|adc|sbb|inc|dec|not|neg|shl|shr|sal|sar|rol|ror|rcl|rcr)$/i;
const MAX_LINE = 300;

const float32 = s => { const b = Buffer.alloc(4); b.writeFloatLE(Number(s), 0); return '0x' + b.readUInt32LE(0).toString(16); };
const hexOf = d => { const n = BigInt(d); return (n < 0n ? '-0x' : '0x') + (n < 0n ? -n : n).toString(16); };

// Turns one Cheat Engine assembly line into {asm} (placeholders kept) or {error}.
function normalize(line, isName) {
  const src = String(line || '').trim();
  if (src.length > MAX_LINE) return { error: 'A script line is too long' };
  const m = /^((?:(?:rep|repe|repz|repne|repnz|lock)\s+)*)([A-Za-z][A-Za-z0-9]*)\b\s*([\s\S]*)$/.exec(src);
  if (!m) return { error: 'Script line "' + src.slice(0, 40) + '" could not be read' };
  const mnem = m[2].toLowerCase();
  if (BAD.test(mnem)) return { error: 'Script uses the instruction "' + mnem + '", which CheeseDigg never allows' };
  if (/[;`'"]/.test(m[3].replace(/"[A-Za-z0-9_ .\-()]+\.(?:dll|exe)"/gi, ''))) return { error: 'Script line "' + src.slice(0, 40) + '" uses text CheeseDigg cannot read' };
  if (/\(double\)/i.test(m[3])) return { error: 'Script uses a (double) value in an instruction (not supported)' };
  let ops = m[3]
    .replace(/\(float\)\s*(-?\d+(?:\.\d+)?(?:e[+-]?\d+)?)/gi, (_, f) => float32(f))
    .replace(/#(-?\d+)/g, (_, d) => hexOf(d))
    .replace(/\$([0-9A-Fa-f]+)/g, '0x$1')
    .replace(/"([A-Za-z0-9_ .\-()]+\.(?:dll|exe))"/gi, (_, mod) => '{{@' + mod + '}}');
  let bad = null;
  ops = ops.replace(/(\{\{[^}]+\}\})|(-?0x[0-9A-Fa-f]+)|\b([A-Za-z_][\w.]*(?:::[A-Za-z_~]\w*)*)|\b([0-9][0-9A-Fa-f]*)\b/g, (all, ph, hx, id, hex) => {
    if (ph || hx) return all;
    if (id) {
      if (/\.(?:dll|exe)$/i.test(id)) return '{{@' + id + '}}';
      if (isName(id)) return '{{' + id + '}}';
      if (REG.test(id) || WORD.test(id)) return id;
      if (/^[0-9A-Fa-f]+$/.test(id)) return '0x' + id;     // hex numbers that start with a letter (DEAD)
      bad = bad || id; return all;
    }
    return '0x' + hex;                                        // numbers are hex in Cheat Engine scripts
  });
  if (bad) return { error: 'Script uses the name "' + bad + '", which CheeseDigg cannot find' };
  // Cheat Engine writes memory with a plain number as a dword when no size is given
  if (IMM_SIZE.test(mnem) && /\[/.test(ops) && !/\b(?:byte|word|dword|qword|tword|oword|xmmword|ymmword)\b/i.test(ops)) {
    const outside = ops.replace(/\[[^\]]*\]/g, ' ');
    const hasReg = outside.split(/[\s,+\-*]+/).some(t => REG.test(t));
    if (!hasReg) ops = ops.replace(/\[/, 'dword ptr [');
  }
  return { asm: (m[1] ? m[1].trim().toLowerCase() + ' ' : '') + mnem + (ops.trim() ? ' ' + ops.trim() : '') };
}

// db / dw / dd / dq data lines inside a cave: numbers (hex by default, #decimal, (float)) -> bytes
function data(kind, rest) {
  const size = { db: 1, dw: 2, dd: 4, dq: 8 }[kind.toLowerCase()];
  const out = [];
  for (let tok of rest.split(',').map(s => s.trim()).filter(Boolean)) {
    let v;
    if (/^\(float\)/i.test(tok)) { if (size !== 4) return null; v = BigInt(float32(tok.replace(/^\(float\)\s*/i, ''))); }
    else if (/^#-?\d+$/.test(tok)) v = BigInt(tok.slice(1));
    else if (/^(?:0x|\$)?[0-9A-Fa-f]{1,16}$/.test(tok)) v = BigInt('0x' + tok.replace(/^(0x|\$)/i, ''));
    else return null;
    if (v < 0n) v += 1n << BigInt(size * 8);
    if (v >= 1n << BigInt(size * 8)) return null;
    for (let i = 0; i < size; i++) out.push(Number((v >> BigInt(8 * i)) & 0xffn));
  }
  return out.length ? out : null;
}

module.exports = { normalize, data, float32 };
