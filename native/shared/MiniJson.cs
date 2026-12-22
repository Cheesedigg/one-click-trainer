// Code protection (2026-12-08): stand-in for System.Web.Script.Serialization.JavaScriptSerializer, so the helpers
// can be compiled as native programs (.NET Native AOT, scripts/build-aot.cjs). Same behaviour the helpers rely on:
// Deserialize<Dictionary<string,object>> gives nested Dictionary<string,object> + ArrayList; DeserializeObject gives
// object[] for arrays; numbers become int, long or decimal; Serialize writes dictionaries, lists, anonymous objects.
// Only compiled into native builds (the classic .NET Framework builds keep using System.Web.Extensions).
using System;
using System.Collections;
using System.Collections.Generic;
using System.Globalization;
using System.Reflection;
using System.Text;

namespace System.Web.Script.Serialization
{
    public class JavaScriptSerializer
    {
        public int MaxJsonLength { get; set; }
        public int RecursionLimit { get; set; }

        public T Deserialize<T>(string input) { return (T)Parse(input, true); }
        public object DeserializeObject(string input) { return Parse(input, false); }

        static object Parse(string s, bool arrayList)
        {
            if (s == null) throw new ArgumentNullException("input");
            int i = 0; object v = Value(s, ref i, arrayList, 0); Ws(s, ref i);
            if (i != s.Length) throw new ArgumentException("Invalid JSON primitive: " + s.Substring(i, Math.Min(20, s.Length - i)));
            return v;
        }

        static void Ws(string s, ref int i) { while (i < s.Length && char.IsWhiteSpace(s[i])) i++; }

        static object Value(string s, ref int i, bool al, int depth)
        {
            if (depth > 200) throw new ArgumentException("JSON too deep");
            Ws(s, ref i);
            if (i >= s.Length) throw new ArgumentException("Unexpected end of JSON");
            char c = s[i];
            if (c == '{')
            {
                var d = new Dictionary<string, object>(); i++; Ws(s, ref i);
                if (i < s.Length && s[i] == '}') { i++; return d; }
                while (true)
                {
                    Ws(s, ref i); if (i >= s.Length || s[i] != '"') throw new ArgumentException("Invalid object");
                    string k = Str(s, ref i); Ws(s, ref i);
                    if (i >= s.Length || s[i] != ':') throw new ArgumentException("Invalid object"); i++;
                    d[k] = Value(s, ref i, al, depth + 1); Ws(s, ref i);
                    if (i < s.Length && s[i] == ',') { i++; continue; }
                    if (i < s.Length && s[i] == '}') { i++; return d; }
                    throw new ArgumentException("Invalid object");
                }
            }
            if (c == '[')
            {
                var list = new ArrayList(); i++; Ws(s, ref i);
                if (i < s.Length && s[i] == ']') { i++; return al ? (object)list : list.ToArray(); }
                while (true)
                {
                    list.Add(Value(s, ref i, al, depth + 1)); Ws(s, ref i);
                    if (i < s.Length && s[i] == ',') { i++; continue; }
                    if (i < s.Length && s[i] == ']') { i++; return al ? (object)list : list.ToArray(); }
                    throw new ArgumentException("Invalid array");
                }
            }
            if (c == '"') return Str(s, ref i);
            if (Lit(s, ref i, "true")) return true;
            if (Lit(s, ref i, "false")) return false;
            if (Lit(s, ref i, "null")) return null;
            return Num(s, ref i);
        }

        static bool Lit(string s, ref int i, string w) { if (string.CompareOrdinal(s, i, w, 0, w.Length) == 0) { i += w.Length; return true; } return false; }

        static object Num(string s, ref int i)
        {
            int st = i; if (i < s.Length && (s[i] == '-' || s[i] == '+')) i++;
            bool frac = false;
            while (i < s.Length && (char.IsDigit(s[i]) || s[i] == '.' || s[i] == 'e' || s[i] == 'E' || ((s[i] == '-' || s[i] == '+') && (s[i - 1] == 'e' || s[i - 1] == 'E')))) { if (!char.IsDigit(s[i])) frac = true; i++; }
            string t = s.Substring(st, i - st);
            if (t.Length == 0 || t == "-" || t == "+") throw new ArgumentException("Invalid JSON primitive");
            if (!frac)
            {
                int n; if (int.TryParse(t, NumberStyles.AllowLeadingSign, CultureInfo.InvariantCulture, out n)) return n;
                long l; if (long.TryParse(t, NumberStyles.AllowLeadingSign, CultureInfo.InvariantCulture, out l)) return l;
            }
            decimal m; if (decimal.TryParse(t, NumberStyles.Float, CultureInfo.InvariantCulture, out m)) return m;
            return double.Parse(t, NumberStyles.Float, CultureInfo.InvariantCulture);
        }

        static string Str(string s, ref int i)
        {
            var b = new StringBuilder(); i++;
            while (i < s.Length)
            {
                char c = s[i++];
                if (c == '"') return b.ToString();
                if (c != '\\') { b.Append(c); continue; }
                if (i >= s.Length) break;
                char e = s[i++];
                switch (e)
                {
                    case 'n': b.Append('\n'); break; case 'r': b.Append('\r'); break; case 't': b.Append('\t'); break;
                    case 'b': b.Append('\b'); break; case 'f': b.Append('\f'); break;
                    case 'u': if (i + 4 > s.Length) throw new ArgumentException("Invalid string"); b.Append((char)Convert.ToInt32(s.Substring(i, 4), 16)); i += 4; break;
                    default: b.Append(e); break;
                }
            }
            throw new ArgumentException("Unterminated string");
        }

        public string Serialize(object o) { var b = new StringBuilder(); Write(b, o, 0); return b.ToString(); }

        static void Write(StringBuilder b, object o, int depth)
        {
            if (depth > 100) throw new InvalidOperationException("Object too deep to serialize");
            if (o == null || o is DBNull) { b.Append("null"); return; }
            string s = o as string; if (s != null) { Quote(b, s); return; }
            if (o is char) { Quote(b, o.ToString()); return; }
            if (o is bool) { b.Append((bool)o ? "true" : "false"); return; }
            if (o is Enum) { b.Append(Convert.ToInt64(o, CultureInfo.InvariantCulture).ToString(CultureInfo.InvariantCulture)); return; }
            if (o is double) { double d = (double)o; b.Append(double.IsNaN(d) || double.IsInfinity(d) ? "null" : d.ToString("R", CultureInfo.InvariantCulture)); return; }
            if (o is float) { float f = (float)o; b.Append(float.IsNaN(f) || float.IsInfinity(f) ? "null" : ((double)f).ToString("R", CultureInfo.InvariantCulture)); return; }
            if (o is decimal || o is int || o is long || o is short || o is byte || o is sbyte || o is uint || o is ulong || o is ushort) { b.Append(((IFormattable)o).ToString(null, CultureInfo.InvariantCulture)); return; }
            if (o is IntPtr) { b.Append(((IntPtr)o).ToInt64().ToString(CultureInfo.InvariantCulture)); return; }
            if (o is Guid) { Quote(b, o.ToString()); return; }
            var dict = o as IDictionary;
            if (dict != null)
            {
                b.Append('{'); bool first = true;
                foreach (DictionaryEntry e in dict) { if (!first) b.Append(','); first = false; Quote(b, Convert.ToString(e.Key, CultureInfo.InvariantCulture)); b.Append(':'); Write(b, e.Value, depth + 1); }
                b.Append('}'); return;
            }
            var en = o as IEnumerable;
            if (en != null)
            {
                b.Append('['); bool first = true;
                foreach (var x in en) { if (!first) b.Append(','); first = false; Write(b, x, depth + 1); }
                b.Append(']'); return;
            }
            // Plain or anonymous object: public properties, then public fields (the build roots this assembly so they stay readable).
            b.Append('{'); bool f1 = true; Type t = o.GetType();
            foreach (var p in t.GetProperties(BindingFlags.Public | BindingFlags.Instance))
            {
                if (p.GetIndexParameters().Length != 0 || !p.CanRead) continue;
                if (!f1) b.Append(','); f1 = false; Quote(b, p.Name); b.Append(':'); Write(b, p.GetValue(o, null), depth + 1);
            }
            foreach (var fi in t.GetFields(BindingFlags.Public | BindingFlags.Instance))
            {
                if (!f1) b.Append(','); f1 = false; Quote(b, fi.Name); b.Append(':'); Write(b, fi.GetValue(o), depth + 1);
            }
            b.Append('}');
        }

        static void Quote(StringBuilder b, string s)
        {
            b.Append('"');
            foreach (char c in s)
            {
                switch (c)
                {
                    case '"': b.Append("\\\""); break; case '\\': b.Append("\\\\"); break;
                    case '\n': b.Append("\\n"); break; case '\r': b.Append("\\r"); break; case '\t': b.Append("\\t"); break;
                    case '\b': b.Append("\\b"); break; case '\f': b.Append("\\f"); break;
                    default:
                        if (c < 0x20 || c == '<' || c == '>' || c == '&' || c == '\'' || c == (char)0x2028 || c == (char)0x2029) b.Append("\\u").Append(((int)c).ToString("x4"));
                        else b.Append(c);
                        break;
                }
            }
            b.Append('"');
        }
    }
}
