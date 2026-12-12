using Bjarnoy.Domain.Trade;
using Bjarnoy.Domain.World;

namespace Bjarnoy.Infrastructure.Entities;

/// <summary>
/// A trade offer's stored form. Unlike <see cref="SettlementEntity"/>'s
/// buildings/queue, offers and their <see cref="ShipmentEntity"/> rows are
/// not a nested aggregate synced through one <c>ApplyDomain</c> — each is its
/// own row, queried directly off <c>GameDbContext</c>, because a trade always
/// spans two settlements rather than belonging to one.
/// </summary>
/// <remarks>
/// Everything here is immutable once posted except <see cref="State"/>: the
/// offered/requested amounts, the lane, and the expiry are frozen at post
/// time exactly like the pure <see cref="TradeOffer"/> record they mirror.
/// </remarks>
public class TradeOfferEntity
{
    public Guid Id { get; set; } = Guid.CreateVersion7();

    /// <summary>Denormalized from the poster, so the board query can filter by world without a join.</summary>
    public Guid WorldId { get; set; }

    public Guid PosterSettlementId { get; set; }

    public TradeResource OfferedResource { get; set; }

    public double OfferedAmount { get; set; }

    public TradeResource RequestedResource { get; set; }

    public double RequestedAmount { get; set; }

    public bool GuildOnly { get; set; }

    /// <summary>Game instant, not wall time.</summary>
    public DateTimeOffset PostedAt { get; set; }

    public DateTimeOffset ExpiresAt { get; set; }

    public TradeOfferState State { get; set; } = TradeOfferState.Open;

    /// <summary>
    /// Optimistic-concurrency token, replaced by <c>GameDbContext.SaveChanges</c>
    /// whenever this row is modified. Delivering a shipment touches its offer
    /// so that the two deliveries of one trade (one per settlement, possibly in
    /// concurrent requests) both write this row: under READ COMMITTED the two
    /// requests would otherwise write disjoint rows, each see the other
    /// shipment still undelivered, and neither would complete the offer. With
    /// the shared row, the second writer fails its version check, is retried,
    /// and sees both deliveries.
    /// </summary>
    public Guid Version { get; set; }

    public TradeOffer ToDomain() => new()
    {
        Id = Id,
        OffererSettlementId = PosterSettlementId,
        OfferedResource = OfferedResource,
        OfferedAmount = OfferedAmount,
        RequestedResource = RequestedResource,
        RequestedAmount = RequestedAmount,
        GuildOnly = GuildOnly,
        PostedAt = PostedAt,
        ExpiresAt = ExpiresAt,
        State = State,
    };
}

/// <summary>
/// One leg of an accepted trade's stored form. <see cref="Movement"/> and
/// <see cref="Shipment.ReturnArrivesAt"/> are a pure function of
/// (from, to, speed, departedAt) — see <see cref="ToDomain"/> — so
/// <see cref="ArrivesAt"/>/<see cref="ReturnArrivesAtGameTime"/> below are a
/// denormalized cache for cheap SQL filtering, not a second source of truth.
/// </summary>
public class ShipmentEntity
{
    public Guid Id { get; set; } = Guid.CreateVersion7();

    /// <summary>The offer this trade came from; null once the offer is gone (it is deleted with its poster's settlement, the carts go on).</summary>
    public Guid? OfferId { get; set; }

    /// <summary>The sending settlement; null once it no longer exists (its Longhouse was destroyed). The cargo still arrives.</summary>
    public Guid? FromSettlementId { get; set; }

    /// <summary>
    /// The receiving settlement; null once it no longer exists. The carts still travel the whole way and the cargo is lost when they
    /// arrive (<c>docs/design/economy.md</c>).
    /// </summary>
    public Guid? ToSettlementId { get; set; }

    public TradeResource CargoResource { get; set; }

    public double CargoAmount { get; set; }

    public int Carts { get; set; }

    /// <summary>The frozen path's endpoints — a snapshot of both settlements' centres at accept time.</summary>
    public int FromQ { get; set; }

    public int FromR { get; set; }

    public int ToQ { get; set; }

    public int ToR { get; set; }

    /// <summary>Game instant the cart departed.</summary>
    public DateTimeOffset DepartedAt { get; set; }

    /// <summary>Cached <c>Movement.ArrivesAt</c>, for filtering due shipments without recomputing every row.</summary>
    public DateTimeOffset ArrivesAt { get; set; }

    /// <summary>Cached homeward-leg arrival — when the (now empty) carts are free again.</summary>
    public DateTimeOffset ReturnArrivesAtGameTime { get; set; }

    /// <summary>
    /// When this shipment's cargo was deposited into <see cref="ToSettlementId"/>'s
    /// pool. Null until then; makes delivery idempotent across repeated
    /// lazy settles.
    /// </summary>
    public DateTimeOffset? DeliveredAt { get; set; }

    /// <summary>Rebuilds the frozen movement — recomputes identically from the stored endpoints and departure instant.</summary>
    public Shipment ToDomain() => Shipment.Create(
        Id, OfferId!.Value, FromSettlementId!.Value, ToSettlementId!.Value,
        new HexCoord(FromQ, FromR), new HexCoord(ToQ, ToR),
        CargoResource, CargoAmount, DepartedAt);
}

/// <summary>Immutable record of a completed trade — see <see cref="TradeReport"/>.</summary>
public class TradeReportEntity
{
    public Guid Id { get; set; } = Guid.CreateVersion7();

    public Guid OfferId { get; set; }

    public DateTimeOffset CompletedAt { get; set; }

    public Guid PosterSettlementId { get; set; }

    public Guid AcceptorSettlementId { get; set; }

    /// <summary>The world the trade happened in; scopes the per-player inbox.</summary>
    public Guid WorldId { get; set; }

    /// <summary>The poster's player (<c>SettlementEntity.OwnerId</c>). A report belongs to the players, not to a settlement.</summary>
    public string PosterOwnerId { get; set; } = string.Empty;

    /// <summary>The acceptor's player; see <see cref="PosterOwnerId"/>.</summary>
    public string AcceptorOwnerId { get; set; } = string.Empty;

    /// <summary>Wall time the poster's player first opened it; null = unread.</summary>
    public DateTimeOffset? PosterReadAt { get; set; }

    /// <summary>Wall time the acceptor's player first opened it; null = unread.</summary>
    public DateTimeOffset? AcceptorReadAt { get; set; }

    public TradeResource OfferedResource { get; set; }

    public double OfferedAmount { get; set; }

    public TradeResource RequestedResource { get; set; }

    public double RequestedAmount { get; set; }

    public bool GuildTrade { get; set; }

    public double TravelHours { get; set; }
}
