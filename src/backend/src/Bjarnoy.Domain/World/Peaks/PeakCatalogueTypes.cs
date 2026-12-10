namespace Bjarnoy.Domain.World.Peaks;

// The record types `PeakCatalogueData.g.cs` (built by scripts/mountain-gen-v2/build_catalogue.py from
// src/shared/peak-catalogue.json) is written against. Directions are in the game frame (see `PeakFrame`).

/// <summary>One exit of a piece: the cell it leaves from and the peak-frame direction it leaves in.</summary>
internal readonly record struct PeakExitDef(HexCoord Cell, int Dir);

/// <summary>
/// A range piece: its strength class, its cells around the anchor (0, 0) and its exits. Size -1 is a foothill. A 1-hex
/// range piece may draw its own base art (<paramref name="Base"/>, turned by <paramref name="BaseRot"/> on top of the
/// piece's rotation) instead of the grass tile's.
/// </summary>
internal sealed record PeakPieceDef(string Name, int Size, HexCoord[] Cells, PeakExitDef[] Exits, string? Base = null, int BaseRot = 0);

/// <summary>A water look (spring slot shape): its cells, exits, the cell and edge its water leaves by, and its readability per rotation.</summary>
internal sealed record PeakLookDef(
    string Name,
    HexCoord[] Cells,
    PeakExitDef[] Exits,
    HexCoord OutflowCell,
    int OutflowEdge,
    string[] Readability,
    string Base);
