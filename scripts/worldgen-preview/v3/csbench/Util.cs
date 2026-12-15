using Bjarnoy.Domain.World;
namespace CsBench;

public sealed class OSet
{
    private readonly Dictionary<int, int> _pos = new();
    private readonly List<int> _items = new();
    public int Count => _pos.Count;
    public bool Has(int x) => _pos.ContainsKey(x);
    public bool Add(int x) { if (_pos.ContainsKey(x)) return false; _pos[x] = _items.Count; _items.Add(x); return true; }
    public bool Remove(int x) { if (!_pos.Remove(x, out var p)) return false; _items[p] = -1; return true; }
    public IEnumerable<int> Items() { for (int i = 0; i < _items.Count; i++) if (_items[i] >= 0) yield return _items[i]; }
    public List<int> ToList() { var l = new List<int>(_pos.Count); for (int i = 0; i < _items.Count; i++) if (_items[i] >= 0) l.Add(_items[i]); return l; }
}

public sealed class OMap<TV>
{
    private readonly Dictionary<int, TV> _d = new();
    public readonly List<int> Keys = new();
    public int Count => _d.Count;
    public bool Has(int k) => _d.ContainsKey(k);
    public bool TryGet(int k, out TV v) => _d.TryGetValue(k, out v);
    public TV this[int k] => _d[k];
    public void Set(int k, TV v) { if (!_d.ContainsKey(k)) Keys.Add(k); _d[k] = v; }
}

public sealed class MinHeap
{
    private readonly List<double> k = new();
    private readonly List<int> v = new();
    public int Size => k.Count;
    public void Push(double key, int val)
    {
        k.Add(key); v.Add(val);
        int i = k.Count - 1;
        while (i > 0)
        {
            int p = (i - 1) >> 1;
            if (k[p] < key || (k[p] == key && v[p] <= val)) break;
            k[i] = k[p]; v[i] = v[p];
            i = p;
        }
        k[i] = key; v[i] = val;
    }
    public int Pop()
    {
        int top = v[0];
        double lk = k[^1]; int lv = v[^1];
        k.RemoveAt(k.Count - 1); v.RemoveAt(v.Count - 1);
        if (k.Count > 0)
        {
            int i = 0;
            for (; ; )
            {
                int c = 2 * i + 1;
                if (c >= k.Count) break;
                if (c + 1 < k.Count && (k[c + 1] < k[c] || (k[c + 1] == k[c] && v[c + 1] < v[c]))) c++;
                if (lk < k[c] || (lk == k[c] && lv <= v[c])) break;
                k[i] = k[c]; v[i] = v[c];
                i = c;
            }
            k[i] = lk; v[i] = lv;
        }
        return top;
    }
}

public static class U
{
    public static int Cmp(double d) => d < 0 ? -1 : d > 0 ? 1 : 0; // NaN -> 0 like JS

    /// <summary>Stable sort (JS Array.prototype.sort is stable).</summary>
    public static void StableSort<T>(List<T> list, Comparison<T> cmp)
    {
        int n = list.Count;
        if (n < 2) return;
        if (n <= 48)
        {
            for (int i = 1; i < n; i++)
            {
                var x = list[i]; int j = i - 1;
                while (j >= 0 && cmp(list[j], x) > 0) { list[j + 1] = list[j]; j--; }
                list[j + 1] = x;
            }
            return;
        }
        var arr = list.ToArray();
        var idx = new int[n];
        for (int i = 0; i < n; i++) idx[i] = i;
        Array.Sort(idx, (a, b) => { int c = cmp(arr[a], arr[b]); return c != 0 ? c : a.CompareTo(b); });
        for (int i = 0; i < n; i++) list[i] = arr[idx[i]];
    }

    public static double Round(double x) => Math.Floor(x + 0.5); // JS Math.round
    public static double Hash2(int x, int y, int seed) => ValueNoise.Hash2(x, y, seed);
}
