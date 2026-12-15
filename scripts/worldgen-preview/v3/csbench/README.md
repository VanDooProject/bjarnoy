# V3 prototype: C# port for benchmarking

A line-by-line C# port of the V3 prototype's graph path (`../v3Generator.ts` up to the `riverAlgo === 'graph'` return, and
`../v3Rivers.ts`), with the "Network A" parameters of `../review.ts` hard-coded. It prints per-island checksums and timings;
`dump.ts` prints the same from the TS prototype, so the two can be compared line by line.

```bash
cd src/frontend && npx tsx ../../scripts/worldgen-preview/v3/csbench/dump.ts
cd scripts/worldgen-preview/v3/csbench && dotnet run -c Release
```

The assembly is named `Bjarnoy.Domain.Tests` only to see `Bjarnoy.Domain` internals. Not part of `Bjarnoy.slnx`.
