import { run, setOutput } from "../../lib/actions.ts";
import { getBotToken } from "../../lib/bot.ts";

await run(async () => {
  setOutput("token", await getBotToken());
});
