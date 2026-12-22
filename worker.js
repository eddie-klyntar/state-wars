export { ArenaHub } from "./arena.js";

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname.startsWith("/api/") || url.pathname === "/ws") {
      const id = env.ARENA.idFromName("state-wars-global");
      const stub = env.ARENA.get(id);
      if (url.pathname === "/ws") return stub.fetch(request);
      const target = new URL(request.url);
      target.hostname = "arena.internal";
      target.protocol = "https:";
      if (target.pathname.startsWith("/api/")) target.pathname = target.pathname.replace(/^\/api/, "");
      return stub.fetch(new Request(target, request));
    }

    return env.ASSETS.fetch(request);
  }
};
