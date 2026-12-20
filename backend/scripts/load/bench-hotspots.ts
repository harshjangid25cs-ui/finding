import { performance } from "node:perf_hooks";
import bcrypt from "bcryptjs";
import sharp from "sharp";

sharp.cache(false);
sharp.concurrency(1);

async function main() {
  const iterations = Math.max(1, Math.min(20, Number(process.argv[2] || 5)));

  let maxEventLoopLagMs = 0;
  let lastTick = performance.now();
  const lagTimer = setInterval(() => {
    const now = performance.now();
    const lag = Math.max(0, now - lastTick - 10);
    if (lag > maxEventLoopLagMs) maxEventLoopLagMs = lag;
    lastTick = now;
  }, 10);

  const hashTimes: number[] = [];
  const compareTimes: number[] = [];
  for (let i = 0; i < iterations; i++) {
    const t0 = performance.now();
    const h = await bcrypt.hash("BenchOnlyPlaceholderPass!", 10);
    hashTimes.push(performance.now() - t0);

    const t1 = performance.now();
    await bcrypt.compare("BenchOnlyPlaceholderPass!", h);
    compareTimes.push(performance.now() - t1);
  }

  const rawJpeg = await sharp({
    create: { width: 1600, height: 1200, channels: 3, background: { r: 120, g: 130, b: 140 } },
  })
    .jpeg({ quality: 85 })
    .toBuffer();

  const sharpTimes: number[] = [];
  for (let i = 0; i < iterations; i++) {
    const t0 = performance.now();
    await sharp(rawJpeg, { limitInputPixels: 25_000_000, failOn: "error" })
      .rotate()
      .resize({ width: 1600, height: 1600, fit: "inside", withoutEnlargement: true })
      .jpeg({ quality: 80 })
      .toBuffer();
    sharpTimes.push(performance.now() - t0);
  }

  clearInterval(lagTimer);
  const avg = (arr: number[]) =>
    Number((arr.reduce((a, b) => a + b, 0) / Math.max(1, arr.length)).toFixed(1));

  console.log(
    JSON.stringify(
      {
        node: process.version,
        iterations,
        bcryptRounds: 10,
        bcryptHashAvgMs: avg(hashTimes),
        bcryptCompareAvgMs: avg(compareTimes),
        sharpReencodeAvgMs: avg(sharpTimes),
        maxEventLoopLagMs: Number(maxEventLoopLagMs.toFixed(1)),
        rssMB: Number((process.memoryUsage().rss / 1048576).toFixed(1)),
      },
      null,
      2
    )
  );
}

main().catch((err) => {
  console.error("BENCH FAILED:", err?.message || "Unexpected error");
  process.exit(1);
});
