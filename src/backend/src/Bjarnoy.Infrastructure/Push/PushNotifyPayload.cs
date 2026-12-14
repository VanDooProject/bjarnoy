using System.Text;
using System.Text.Json;

namespace Bjarnoy.Infrastructure.Push;

/// <summary>
/// The text of one NOTIFY: <c>{"v":1,"n":"&lt;node&gt;","t":&lt;unixMs&gt;,"e":[["&lt;world&gt;","&lt;owner|null&gt;","&lt;kind&gt;",1|0[,"&lt;island&gt;"]],...]}</c>.
/// <c>n</c> and <c>t</c> serve the metrics only. PostgreSQL refuses a payload of 8000 bytes or more, so a batch is split below
/// <see cref="MaxBytes"/>.
/// </summary>
public static class PushNotifyPayload
{
    public const int Version = 1;

    /// <summary>A payload stays below this many UTF-8 bytes (the server's limit is 8000).</summary>
    public const int MaxBytes = 7500;

    /// <summary>The events of one payload, with who sent them and when.</summary>
    public sealed record Decoded(string Node, long UnixMs, IReadOnlyList<PushEvent> Events);

    /// <summary>Packs <paramref name="events"/> into as few payloads as fit <see cref="MaxBytes"/>, in order.</summary>
    public static IReadOnlyList<string> Encode(IReadOnlyList<PushEvent> events, string node, long unixMs)
    {
        ArgumentNullException.ThrowIfNull(events);
        ArgumentNullException.ThrowIfNull(node);

        var head = Encoding.UTF8.GetBytes($"{{\"v\":{Version},\"n\":{JsonSerializer.Serialize(node)},\"t\":{unixMs},\"e\":[");
        var payloads = new List<string>();
        var body = new List<byte>(head);
        var count = 0;

        void Flush()
        {
            if (count == 0)
            {
                return;
            }

            body.AddRange("]}"u8.ToArray());
            payloads.Add(Encoding.UTF8.GetString([.. body]));
            body = new List<byte>(head);
            count = 0;
        }

        foreach (var pushEvent in events)
        {
            var element = EncodeEvent(pushEvent);
            if (count > 0 && body.Count + element.Length + 3 > MaxBytes)
            {
                Flush();
            }

            if (count > 0)
            {
                body.Add((byte)',');
            }

            body.AddRange(element);
            count++;
        }

        Flush();
        return payloads;
    }

    private static byte[] EncodeEvent(PushEvent pushEvent)
    {
        using var stream = new MemoryStream();
        using (var writer = new Utf8JsonWriter(stream))
        {
            writer.WriteStartArray();
            writer.WriteStringValue(pushEvent.WorldId);
            if (pushEvent.OwnerId is null)
            {
                writer.WriteNullValue();
            }
            else
            {
                writer.WriteStringValue(pushEvent.OwnerId);
            }

            writer.WriteStringValue(PushKindNames.ToWire(pushEvent.Kind));
            writer.WriteNumberValue(pushEvent.Nudge ? 1 : 0);
            if (pushEvent.IslandId is { } island)
            {
                writer.WriteStringValue(island);
            }
            writer.WriteEndArray();
        }

        return stream.ToArray();
    }

    /// <summary>
    /// Reads a payload. Returns null for a version this node does not know or a text that does not parse; the world ids that
    /// can still be read from it come back in <paramref name="worlds"/> (empty when none can).
    /// </summary>
    public static Decoded? TryDecode(string payload, out IReadOnlyList<Guid> worlds)
    {
        worlds = [];
        try
        {
            using var document = JsonDocument.Parse(payload);
            var root = document.RootElement;
            if (root.ValueKind != JsonValueKind.Object)
            {
                return null;
            }

            worlds = ReadWorlds(root);
            if (!root.TryGetProperty("v", out var v) || v.ValueKind != JsonValueKind.Number || v.GetInt32() != Version)
            {
                return null;
            }

            var node = root.GetProperty("n").GetString() ?? string.Empty;
            var unixMs = root.GetProperty("t").GetInt64();
            var events = new List<PushEvent>();
            foreach (var element in root.GetProperty("e").EnumerateArray())
            {
                var length = element.GetArrayLength();
                if (length is not (4 or 5)
                    || !PushKindNames.TryFromWire(element[2].GetString(), out var kind))
                {
                    return null;
                }

                var owner = element[1].ValueKind == JsonValueKind.Null ? null : element[1].GetString();
                Guid? island = length == 5 ? element[4].GetGuid() : null;
                events.Add(new PushEvent(element[0].GetGuid(), owner, kind, element[3].GetInt32() != 0, island));
            }

            return new Decoded(node, unixMs, events);
        }
        catch (Exception ex) when (ex is JsonException or InvalidOperationException or FormatException or KeyNotFoundException)
        {
            return null;
        }
    }

    private static List<Guid> ReadWorlds(JsonElement root)
    {
        var found = new HashSet<Guid>();
        try
        {
            if (root.TryGetProperty("e", out var events) && events.ValueKind == JsonValueKind.Array)
            {
                foreach (var element in events.EnumerateArray())
                {
                    if (element.ValueKind == JsonValueKind.Array && element.GetArrayLength() > 0
                        && element[0].ValueKind == JsonValueKind.String && element[0].TryGetGuid(out var world))
                    {
                        found.Add(world);
                    }
                }
            }
        }
        catch (InvalidOperationException)
        {
            // The shape is not what a v1 payload has; whatever was read so far is all there is.
        }

        return [.. found];
    }
}
