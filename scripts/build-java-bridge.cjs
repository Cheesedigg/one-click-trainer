'use strict';
// Builds native/java/CheeseDiggJava.java -> trainer-runtime/java/CheeseDiggJava.jar (+ .sha256): a Java 8 agent jar
// (Premain-Class), compiled with any JDK 9+ using --release 8. JDK: JAVA_HOME, else work/android-tools/jdk-*.
const fs = require('node:fs'), path = require('node:path'), os = require('node:os'), crypto = require('node:crypto'), { execFileSync } = require('node:child_process');
const root = path.join(__dirname, '..'), out = path.join(root, 'trainer-runtime', 'java');
function jdk() { const c = []; if (process.env.JAVA_HOME) c.push(process.env.JAVA_HOME); const t = path.join(root, 'work', 'android-tools'); try { for (const d of fs.readdirSync(t)) if (/^jdk-/.test(d)) c.push(path.join(t, d)); } catch {} for (const d of c) if (fs.existsSync(path.join(d, 'bin', 'javac.exe'))) return d; throw Error('No JDK found (set JAVA_HOME)'); }
const home = jdk(), tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cd-java-'));
execFileSync(path.join(home, 'bin', 'javac.exe'), ['--release', '8', '-nowarn', '-d', tmp, path.join(root, 'native', 'java', 'CheeseDiggJava.java')], { stdio: 'inherit' });
fs.writeFileSync(path.join(tmp, 'MANIFEST.MF'), 'Manifest-Version: 1.0\nPremain-Class: cheesedigg.CheeseDiggJava\nAgent-Class: cheesedigg.CheeseDiggJava\nCreated-By: CheeseDigg\n');
fs.mkdirSync(out, { recursive: true });
// a running game keeps its jar open, so every build gets its own name (CheeseDiggJava-<hash of the source>.jar); current.txt names it
const src = fs.readFileSync(path.join(root, 'native', 'java', 'CheeseDiggJava.java')), name = 'CheeseDiggJava-' + crypto.createHash('sha256').update(src).digest('hex').slice(0, 8) + '.jar', jar = path.join(out, name);
try { fs.unlinkSync(jar); } catch {}
execFileSync(path.join(home, 'bin', 'jar.exe'), ['cfm', jar, path.join(tmp, 'MANIFEST.MF'), '-C', tmp, 'cheesedigg'], { stdio: 'inherit' });
fs.rmSync(tmp, { recursive: true, force: true });
fs.writeFileSync(jar + '.sha256', crypto.createHash('sha256').update(fs.readFileSync(jar)).digest('hex') + '\n');
fs.writeFileSync(path.join(out, 'current.txt'), name + '\n');
for (const f of fs.readdirSync(out)) if (/^CheeseDiggJava(-[0-9a-f]{8})?\.jar(\.sha256)?$/.test(f) && !f.startsWith(name)) try { fs.unlinkSync(path.join(out, f)); } catch {}
console.log('built', jar);
