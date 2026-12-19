namespace Bjarnoy.Domain.World.V3;

// Scratch structures of the V3 generator, shared by the bog layout and the river network. They reproduce the iteration order of the
// frontend twin's JavaScript Map and Set (insertion order, a delete then an add moves to the end) so both give the same island.

/// <summary>Insertion-ordered set over tile indices 0..n-1 (JS Set semantics: delete + add moves to the end).</summary>
internal sealed class OSet
{
    private readonly int[] _pos;
    private readonly List<int> _items = new();
    private int _count;
    public OSet(int n) { _pos = new int[n]; Array.Fill(_pos, -1); }
    public int Count => _count;
    public bool Has(int x) => _pos[x] >= 0;
    public bool Add(int x) { if (_pos[x] >= 0) return false; _pos[x] = _items.Count; _items.Add(x); _count++; return true; }
    public bool Remove(int x) { int p = _pos[x]; if (p < 0) return false; _pos[x] = -1; _items[p] = -1; _count--; return true; }
    /// <summary>Raw item list including -1 tombstones, in insertion order.</summary>
    public List<int> Raw => _items;
}

/// <summary>Insertion-ordered map over tile indices 0..n-1 (keys are never removed).</summary>
internal sealed class OMap<TV>
{
    private readonly TV[] _v;
    private readonly int[] _idx;
    public readonly List<int> Keys = new();
    public OMap(int n) { _v = new TV[n]; _idx = new int[n]; Array.Fill(_idx, -1); }
    public int Count => Keys.Count;
    public bool Has(int k) => _idx[k] >= 0;
    /// <summary>Position of the key in insertion order, or -1.</summary>
    public int Order(int k) => _idx[k];
    public bool TryGet(int k, out TV v) { v = _v[k]; return _idx[k] >= 0; }
    public TV this[int k] => _v[k];
    public void Set(int k, TV v) { if (_idx[k] < 0) { _idx[k] = Keys.Count; Keys.Add(k); } _v[k] = v; }
}

/// <summary>Epoch-stamped scratch membership over tile indices; Clear() is O(1).</summary>
internal sealed class Stamp
{
    private readonly int[] _a;
    private int _cur = 1;
    public Stamp(int n) { _a = new int[n]; }
    public void Clear() { _cur++; }
    public bool Has(int i) => i >= 0 && _a[i] == _cur;
    public bool Add(int i) { if (_a[i] == _cur) return false; _a[i] = _cur; return true; }
}

internal sealed class MinHeap
{
    private double[] k = new double[64];
    private int[] v = new int[64];
    private int n;
    public int Size => n;
    public void Clear() { n = 0; }
    public void Push(double key, int val)
    {
        if (n == k.Length) { Array.Resize(ref k, n * 2); Array.Resize(ref v, n * 2); }
        int i = n++;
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
        n--;
        double lk = k[n]; int lv = v[n];
        if (n > 0)
        {
            int i = 0;
            for (; ; )
            {
                int c = 2 * i + 1;
                if (c >= n) break;
                if (c + 1 < n && (k[c + 1] < k[c] || (k[c + 1] == k[c] && v[c + 1] < v[c]))) c++;
                if (lk < k[c] || (lk == k[c] && lv <= v[c])) break;
                k[i] = k[c]; v[i] = v[c];
                i = c;
            }
            k[i] = lk; v[i] = lv;
        }
        return top;
    }
}

internal static class U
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

    /// <summary>JS Math.round.</summary>
    public static double Round(double x) => Math.Floor(x + 0.5);

    public static double Hash2(int x, int y, int seed) => ValueNoise.Hash2(x, y, seed);
}
