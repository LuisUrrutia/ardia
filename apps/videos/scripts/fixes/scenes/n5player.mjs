export default {
  session: "session-0251n5-player.json",
  instance: { allowAudio: true },
  switches: ["--autoplay-policy=no-user-gesture-required"],
  async setup(ctx) {
    for (const tab of ["m1", "m2", "m3", "t1"]) {
      await ctx.call("activate_tab", { tab });
      await ctx.sleep(1500);
    }
    await ctx.move(300, 560);
  },
  async act(ctx) {
    await ctx.sleep(300);
    ctx.mark("go");
    await ctx.sleep(700);
    await ctx.glide(110, 917, 600);
    await ctx.sleep(1100);
    await ctx.drag([[213, 926], [95, 926], [250, 926]], 1300);
    const volume = (await ctx.call("media.list")).find((m) => m.tab === "m1")?.volume;
    ctx.callout(volume === undefined ? "No volume control" : `Volume ${Math.round(volume * 100)}%`, { tone: volume === undefined ? "bad" : "good", place: "top" });
    await ctx.sleep(900);
    await ctx.click(160, 742);
    await ctx.sleep(1400);
    ctx.endCallout();
    await ctx.glide(300, 560, 500);
  },
};
