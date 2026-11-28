// The web app with stand-in models: no key and no network. For working on the page.
//   node tools/dev-fake.mjs        then open http://localhost:8787
import { createServer } from "node:http";
import { createApp } from "../server.mjs";
import { fakeDecide, fakeGenerate } from "../test/fake.mjs";

const port = Number(process.env.PORT) || 8787;
createServer(createApp({ decide: fakeDecide, generate: fakeGenerate })).listen(port, "127.0.0.1", () => console.log(`Kiebitz (stand-in model) is on http://localhost:${port}`));
