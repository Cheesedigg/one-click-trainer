// CheeseDigg Java bridge (0.10.735). First-party. Loaded into a Java game (Slay the Spire and other libGDX / LWJGL games)
// through Java's own JAVA_TOOL_OPTIONS=-javaagent:... setting when CheeseDigg starts the game. No game file is changed.
// It answers a fixed set of commands on 127.0.0.1 (ports 47993-48002), one line per connection, each starting with the
// secret token from %TEMP%\cheesedigg-java-<pid>.token (or the CHEESEDIGG_JAVA_TOKEN setting given at start):
//   ping | scan | read <path>... | write <path> <number> | hold <path> <number> | unhold <path>... | unholdall | holds
// A path is  full.class.Name::field.field.field  (static field of a game class, then instance fields; name[i] = entry i
// of an array or list). Only existing number fields are changed. Nothing received is run as code.
package cheesedigg;

import java.io.*;
import java.lang.instrument.Instrumentation;
import java.lang.management.ManagementFactory;
import java.lang.reflect.*;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.security.CodeSource;
import java.util.*;

public final class CheeseDiggJava {
  static final int PROTOCOL = 1, PORT0 = 47993, PORTS = 10, MAX_ROWS = 6000, MAX_OBJECTS = 40000, MAX_DEPTH = 4, MAX_ENTRIES = 4;
  static Instrumentation inst; static String token; static String pid; static volatile boolean started; static final long T0 = System.currentTimeMillis();
  static String gameDir = "";

  public static void premain(String args, Instrumentation i) { start(i); }
  public static void agentmain(String args, Instrumentation i) { start(i); }
  static synchronized void start(Instrumentation i) {
    if (started) return; started = true; inst = i;
    String n = ManagementFactory.getRuntimeMXBean().getName(); pid = n.contains("@") ? n.substring(0, n.indexOf('@')) : n;
    try { gameDir = new File(".").getCanonicalPath().toLowerCase(Locale.ROOT); } catch (Exception e) { }
    Thread t = new Thread(CheeseDiggJava::run, "CheeseDigg bridge"); t.setDaemon(true); t.start();
    Thread h = new Thread(CheeseDiggJava::holdLoop, "CheeseDigg hold"); h.setDaemon(true); h.start();
  }
  static File tmp(String ext) { return new File(System.getProperty("java.io.tmpdir"), "cheesedigg-java-" + pid + "." + ext); }
  static boolean validToken(String t) { if (t == null || t.length() != 48) return false; for (char c : t.toCharArray()) if (!((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f'))) return false; return true; }
  static String readFile(File f) { try { return new String(java.nio.file.Files.readAllBytes(f.toPath()), StandardCharsets.UTF_8).trim(); } catch (Exception e) { return null; } }
  static void writeFile(File f, String s) { try { java.nio.file.Files.write(f.toPath(), s.getBytes(StandardCharsets.UTF_8)); } catch (Exception e) { } }

  static void run() {
    try {
      token = System.getenv("CHEESEDIGG_JAVA_TOKEN");
      for (int i = 0; i < 600 && !validToken(token); i++) { token = readFile(tmp("token")); if (!validToken(token)) Thread.sleep(500); }
      if (!validToken(token)) return;
      writeFile(tmp("token"), token);
      ServerSocket l = null; int port = 0;
      for (int p = PORT0; p < PORT0 + PORTS; p++) { try { l = new ServerSocket(p, 8, InetAddress.getLoopbackAddress()); port = p; break; } catch (IOException e) { l = null; } }
      if (l == null) { writeFile(tmp("port"), "ERR no-port"); return; }
      writeFile(tmp("port"), Integer.toString(port));
      while (true) { try (Socket c = l.accept()) { serve(c); } catch (Exception e) { } }
    } catch (Exception e) { }
  }
  static void serve(Socket c) throws IOException {
    c.setSoTimeout(5000); InputStream in = c.getInputStream(); ByteArrayOutputStream buf = new ByteArrayOutputStream(); int b;
    while (buf.size() < 65536 && (b = in.read()) >= 0 && b != '\n') buf.write(b);
    String line = new String(buf.toByteArray(), StandardCharsets.UTF_8).trim(); String answer;
    try { int sp = line.indexOf(' '); if (sp != 48 || !line.substring(0, 48).equals(token)) answer = "ERR auth"; else answer = command(line.substring(49).trim()); }
    catch (Throwable e) { answer = "ERR java " + clean(String.valueOf(e)); }
    OutputStream o = c.getOutputStream(); o.write((answer + "\n").getBytes(StandardCharsets.UTF_8)); o.flush();
  }
  static String clean(String m) { m = m.replace('\n', ' ').replace('\r', ' ').replace('\t', ' '); return m.length() > 150 ? m.substring(0, 150) : m; }
  static boolean ready() { return System.currentTimeMillis() - T0 > 10000; }

  static String command(String cmd) {
    String[] a = cmd.split(" +"); if (a.length == 0 || a[0].isEmpty()) return "ERR empty";
    switch (a[0]) {
      case "ping": return "OK CheeseDigg-Java " + PROTOCOL + " " + System.getProperty("java.version") + (ready() ? " ready" : " loading");
      case "scan": return ready() ? scan() : "ERR game busy";
      case "read": { StringBuilder sb = new StringBuilder(); for (int i = 1; i < a.length && i <= 200; i++) { Double v = tryRead(a[i]); sb.append(a[i]).append('\t').append(v != null ? num(v) : "-").append('\n'); } return sb.toString(); }
      case "write": { if (a.length != 3) return "ERR args"; Double v = parseNum(a[2]); if (v == null) return "ERR value"; return tryWrite(a[1], v) ? "OK" : "ERR missing"; }
      case "hold": {
        if (a.length != 3) return "ERR args"; Double v = parseNum(a[2]); if (v == null) return "ERR value"; if (tryRead(a[1]) == null) return "ERR missing";
        synchronized (holds) { Hold h = holds.get(a[1]); if (h == null) { if (holds.size() >= 96) return "ERR too many"; h = new Hold(); h.path = a[1]; holds.put(a[1], h); } h.value = v; h.until = System.currentTimeMillis() + 5000; }
        tryWrite(a[1], v); return "OK";
      }
      case "unhold": synchronized (holds) { for (int i = 1; i < a.length; i++) holds.remove(a[i]); } return "OK";
      case "unholdall": synchronized (holds) { holds.clear(); } return "OK";
      case "holds": { StringBuilder sb = new StringBuilder(); synchronized (holds) { for (Hold h : holds.values()) sb.append(h.path).append('\t').append(h.frames).append('\t').append(h.fights).append('\t').append(num(h.seen)).append('\n'); } return sb.toString(); }
      case "speed": return "ERR no speed";
      case "pause": return "ERR no pause";
      default: return "ERR unknown command";
    }
  }
  static String num(double v) { if (Double.isNaN(v) || Double.isInfinite(v)) return "-"; if (v == Math.rint(v) && Math.abs(v) < 1e15) return Long.toString((long) v); return Double.toString(v); }
  static Double parseNum(String s) { try { double v = Double.parseDouble(s); return Double.isNaN(v) || Double.isInfinite(v) || Math.abs(v) > 1e15 ? null : v; } catch (Exception e) { return null; } }

  // ---- holding values (re-written every ~16 ms; expire 5 s after the last hold unless renewed) ----
  static final class Hold { String path; double value, seen; int frames, fights; long until; }
  static final Map<String, Hold> holds = new HashMap<>();
  static void holdLoop() {
    while (true) {
      try {
        List<Hold> list; synchronized (holds) { long now = System.currentTimeMillis(); holds.values().removeIf(h -> h.until < now); list = new ArrayList<>(holds.values()); }
        for (Hold h : list) { Double cur = tryRead(h.path); if (cur == null) continue; h.frames++; if (Math.abs(cur - h.value) > 1e-6) { h.fights++; h.seen = cur; tryWrite(h.path, h.value); } }
      } catch (Throwable e) { }
      try { Thread.sleep(16); } catch (InterruptedException e) { return; }
    }
  }

  // ---- game classes: loaded from the game's own folder (not the Java runtime, not libraries) ----
  static final String[] LIBS = { "java.", "javax.", "sun.", "com.sun.", "jdk.", "org.", "net.java.", "com.badlogic.", "com.google.", "com.fasterxml.", "com.esotericsoftware.", "de.", "io.", "kotlin.", "scala.", "com.codedisaster.", "cheesedigg.", "com.jcraft.", "org.lwjgl." };
  static boolean isLib(String n) { for (String p : LIBS) if (n.startsWith(p)) return true; return false; }
  static final Map<Class<?>, Boolean> gameCls = new HashMap<>();
  static boolean isGame(Class<?> c) {
    if (c == null || c.isPrimitive() || c.isArray()) return false;
    synchronized (gameCls) {
      Boolean v = gameCls.get(c); if (v != null) return v;
      boolean g = false; String n = c.getName();
      if (!isLib(n) && c.getClassLoader() != null) {
        try { CodeSource cs = c.getProtectionDomain().getCodeSource(); if (cs != null && cs.getLocation() != null) { String loc = new File(cs.getLocation().toURI()).getCanonicalPath().toLowerCase(Locale.ROOT); g = gameDir.isEmpty() || loc.startsWith(gameDir); } } catch (Throwable e) { }
      }
      gameCls.put(c, g); return g;
    }
  }
  static Map<String, Class<?>> classCache = new HashMap<>();
  static Class<?> findClass(String name) {
    Class<?> c = classCache.get(name); if (c != null) return c;
    for (Class<?> k : inst.getAllLoadedClasses()) if (k.getName().equals(name) && isGame(k)) { classCache.put(name, k); return k; }
    return null;
  }
  static boolean isNumber(Class<?> t) { return t == int.class || t == float.class || t == double.class || t == long.class || t == short.class || t == byte.class || t == boolean.class || t == Integer.class || t == Float.class || t == Double.class || t == Long.class || t == Short.class || t == Byte.class || t == Boolean.class; }
  static double toD(Object v) { if (v instanceof Boolean) return ((Boolean) v) ? 1 : 0; return ((Number) v).doubleValue(); }
  static Field field(Class<?> t, String name, boolean stat) {
    for (Class<?> x = t; x != null && x != Object.class; x = x.getSuperclass()) {
      try { Field f = x.getDeclaredField(name); if (Modifier.isStatic(f.getModifiers()) == stat) { f.setAccessible(true); return f; } } catch (NoSuchFieldException e) { } catch (Throwable e) { return null; }
      if (stat) break;
    }
    return null;
  }
  static String[] parse(String path) { int k = path.indexOf("::"); if (k <= 0 || path.length() > 400) return null; String[] steps = path.substring(k + 2).split("\\."); if (steps.length < 1 || steps.length > 8) return null; for (String s : steps) if (s.isEmpty() || s.length() > 80) return null; return steps; }
  static Object index(Object c, int i) { if (c == null) return null; if (c.getClass().isArray()) return i < Array.getLength(c) && !c.getClass().getComponentType().isPrimitive() ? Array.get(c, i) : null; if (c instanceof List) { List<?> l = (List<?>) c; return i < l.size() ? l.get(i) : null; } return badlogicIndex(c, i); }
  // libGDX com.badlogic.gdx.utils.Array: public "items" array and "size"
  static Object badlogicIndex(Object c, int i) {
    try { if (!c.getClass().getName().equals("com.badlogic.gdx.utils.Array")) return null; Field it = c.getClass().getField("items"), sz = c.getClass().getField("size"); int n = sz.getInt(c); Object arr = it.get(c); return i < n && arr != null ? Array.get(arr, i) : null; } catch (Throwable e) { return null; }
  }
  static int len(Object c) { try { if (c.getClass().isArray()) return Array.getLength(c); if (c instanceof List) return ((List<?>) c).size(); if (c.getClass().getName().equals("com.badlogic.gdx.utils.Array")) return c.getClass().getField("size").getInt(c); } catch (Throwable e) { } return -1; }
  static int[] step(String s, String[] name) { int k = s.indexOf('['); name[0] = s; if (k < 0) return new int[] { -1 }; if (!s.endsWith("]") || k == 0) return null; name[0] = s.substring(0, k); try { int i = Integer.parseInt(s.substring(k + 1, s.length() - 1)); return i >= 0 && i < 10000 ? new int[] { i } : null; } catch (Exception e) { return null; } }
  // Walk to the holder of the last field: returns {holder object (null for static), Field}
  static Object[] locate(String path) {
    String[] steps = parse(path); if (steps == null) return null; Class<?> t = findClass(path.substring(0, path.indexOf("::"))); if (t == null) return null;
    Object cur = null; Class<?> ct = t;
    for (int i = 0; i < steps.length; i++) {
      String[] nm = new String[1]; int[] ix = step(steps[i], nm); if (ix == null) return null;
      Field f = field(ct, nm[0], i == 0); if (f == null) return null;
      if (i == steps.length - 1 && ix[0] < 0) return new Object[] { cur, f };
      try { cur = f.get(i == 0 ? null : cur); } catch (Throwable e) { return null; }
      if (ix[0] >= 0) cur = index(cur, ix[0]);
      if (cur == null) return null; ct = cur.getClass();
      if (i == steps.length - 1) return null; // the last step was an entry: entries of number arrays are not changed
    }
    return null;
  }
  static Double tryRead(String path) {
    Object[] l = locate(path); if (l == null) return null; Field f = (Field) l[1];
    try { Object v = f.get(l[0]); if (v == null || !isNumber(v.getClass())) return null; double d = toD(v); return Double.isNaN(d) || Double.isInfinite(d) ? null : d; } catch (Throwable e) { return null; }
  }
  static boolean tryWrite(String path, double v) {
    Object[] l = locate(path); if (l == null) return false; Field f = (Field) l[1];
    if (Modifier.isFinal(f.getModifiers())) return false;
    try {
      Class<?> t = f.getType(); double r = Math.rint(v); Object o = l[0];
      if (t == int.class) f.setInt(o, (int) Math.max(Integer.MIN_VALUE, Math.min(Integer.MAX_VALUE, r)));
      else if (t == float.class) f.setFloat(o, (float) v);
      else if (t == double.class) f.setDouble(o, v);
      else if (t == long.class) f.setLong(o, (long) r);
      else if (t == short.class) f.setShort(o, (short) Math.max(Short.MIN_VALUE, Math.min(Short.MAX_VALUE, r)));
      else if (t == byte.class) f.setByte(o, (byte) Math.max(Byte.MIN_VALUE, Math.min(Byte.MAX_VALUE, r)));
      else if (t == boolean.class) f.setBoolean(o, v != 0);
      else if (t == Integer.class) f.set(o, (int) r); else if (t == Float.class) f.set(o, (float) v); else if (t == Double.class) f.set(o, v); else if (t == Long.class) f.set(o, (long) r); else if (t == Boolean.class) f.set(o, v != 0);
      else return false;
      return true;
    } catch (Throwable e) { return false; }
  }

  // ---- scan: numbers reachable from static fields of the game's own classes (bounded) ----
  static boolean walkable(Class<?> t) { return t != null && !t.isPrimitive() && !t.isEnum() && !t.isArray() && t != String.class && isGame(t); }
  static void entries(ArrayDeque<Object[]> q, Set<Object> seen, Object v, String p, int depth) {
    int n = len(v); if (n <= 0) return; int taken = 0;
    for (int i = 0; i < n && i < 64 && taken < MAX_ENTRIES; i++) { Object e = index(v, i); if (e == null) continue; taken++; if (walkable(e.getClass()) && seen.add(e)) q.add(new Object[] { e, p + "[" + i + "]", depth }); }
  }
  static boolean leaf(StringBuilder sb, String p, Object v, int depth, int[] rows, Field f) {
    if (!isNumber(v.getClass())) return false; double d = toD(v); if (Double.isNaN(d) || Double.isInfinite(d)) return true;
    if (Modifier.isFinal(f.getModifiers())) return true;
    Class<?> t = v.getClass(); String kind = (t == Boolean.class) ? "b" : (t == Float.class || t == Double.class) ? "f" : "i";
    sb.append(p).append('\t').append(num(d)).append('\t').append(depth).append('\t').append(kind).append('\n'); rows[0]++; return true;
  }
  static final java.util.regex.Pattern PLAYERISH = java.util.regex.Pattern.compile("(?i)^(player|players|hero|character|localplayer|me|wallet|inventory|game|state)$");
  static String scan() {
    StringBuilder sb = new StringBuilder(); int[] rows = { 0 }; Set<Object> seen = Collections.newSetFromMap(new IdentityHashMap<>()); long start = System.currentTimeMillis();
    ArrayDeque<Object[]> q = new ArrayDeque<>();
    // static fields named like the player first, so the player's values get the player's own path (AbstractDungeon::player...)
    for (int pass = 0; pass < 2; pass++)
    for (Class<?> t : inst.getAllLoadedClasses()) {
      if (rows[0] >= MAX_ROWS) break;
      try {
        if (!isGame(t) || t.isInterface() || t.isEnum() || t.isAnonymousClass() || t.getName().contains("$$")) continue;
        for (Field f : t.getDeclaredFields()) {
          if (!Modifier.isStatic(f.getModifiers()) || f.isSynthetic()) continue;
          if (PLAYERISH.matcher(f.getName()).find() != (pass == 0)) continue;
          f.setAccessible(true); Object v; try { v = f.get(null); } catch (Throwable e) { continue; }
          if (v == null) continue; String p = t.getName() + "::" + f.getName();
          if (leaf(sb, p, v, 0, rows, f)) continue;
          if (walkable(v.getClass())) { if (seen.add(v)) q.add(new Object[] { v, p, 0 }); } else entries(q, seen, v, p, 0);
        }
      } catch (Throwable e) { }
    }
    int objects = 0;
    while (!q.isEmpty() && rows[0] < MAX_ROWS && objects < MAX_OBJECTS && System.currentTimeMillis() - start < 20000) {
      Object[] it = q.poll(); Object o = it[0]; String p = (String) it[1]; int depth = (Integer) it[2]; objects++;
      if (depth >= MAX_DEPTH) continue;
      for (Class<?> x = o.getClass(); x != null && x != Object.class && isGame(x); x = x.getSuperclass()) {
        Field[] fs; try { fs = x.getDeclaredFields(); } catch (Throwable e) { continue; }
        for (Field f : fs) {
          if (Modifier.isStatic(f.getModifiers()) || f.isSynthetic()) continue;
          Object v; try { f.setAccessible(true); v = f.get(o); } catch (Throwable e) { continue; }
          if (v == null) continue; String cp = p + "." + f.getName();
          if (leaf(sb, cp, v, depth + 1, rows, f)) continue;
          if (walkable(v.getClass())) { if (seen.add(v)) q.add(new Object[] { v, cp, depth + 1 }); } else entries(q, seen, v, cp, depth + 1);
        }
      }
    }
    sb.insert(0, "# rows " + rows[0] + " objects " + objects + "\n");
    return sb.toString();
  }
}
