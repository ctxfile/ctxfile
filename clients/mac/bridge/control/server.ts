import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage } from "node:http";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";
import { Refused, type Desk } from "./desk.js";

/** How an agent's app reaches the desk. The token goes through its environment, never its arguments. */
export interface Door {
  url: string;
  token: string;
  close: () => void;
}

const window = z.number().int().describe("The number of the window");
const element = z.number().int().describe("The element_index from the last look at this window");

type Turns = <Result>(work: () => Promise<Result>) => Promise<Result>;
/** One step at a time, in order, however many an agent asks for at once. */
function inTurn(): Turns {
  let last: Promise<unknown> = Promise.resolve();
  return (work) => {
    const next = last.then(work, work);
    last = next.catch(() => undefined);
    return next;
  };
}

function tools(desk: Desk, turns: Turns): McpServer {
  const server = new McpServer({ name: "computer", version: "1.0.0" });
  const answer = async (work: () => Promise<string>) => {
    try {
      return { content: [{ type: "text" as const, text: await turns(work) }] };
    } catch (error) {
      if (!(error instanceof Refused)) console.error("Computer control step failed");
      const text = error instanceof Refused ? error.message : "That didn’t work. Look at the window again, or tell the user.";
      return { isError: true, content: [{ type: "text" as const, text }] };
    }
  };
  server.registerTool(
    "open",
    { description: "Open an app by name, a website, or a website in a certain app.", inputSchema: { app: z.string().max(60).optional(), website: z.string().max(2000).optional() } },
    (input) => answer(() => desk.open(input)),
  );
  server.registerTool("windows", { description: "List the open windows you may use.", inputSchema: {} }, () => answer(() => desk.windows()));
  server.registerTool("look", { description: "Read a window: its text, and its controls with their element_index. Do this before every click or typing.", inputSchema: { window } }, (input) => answer(() => desk.look(input.window)));
  server.registerTool("click", { description: "Press a control. The user is asked first when it could send, delete, buy or agree to something.", inputSchema: { window, element } }, (input) => answer(() => desk.click(input.window, input.element)));
  server.registerTool("type", { description: "Type into a text field.", inputSchema: { window, element, text: z.string().min(1).max(4000) } }, (input) => answer(() => desk.type(input.window, input.element, input.text)));
  server.registerTool(
    "press",
    {
      description: "Press one key. For return and delete, say which element they are for, unless you have just typed there.",
      inputSchema: { window, key: z.enum(["return", "tab", "escape", "up", "down", "left", "right", "delete", "pageup", "pagedown"]), element: element.optional() },
    },
    (input) => answer(() => desk.press(input.window, input.key, input.element)),
  );
  server.registerTool("scroll", { description: "Scroll a window by a page.", inputSchema: { window, direction: z.enum(["up", "down", "left", "right"]) } }, (input) => answer(() => desk.scroll(input.window, input.direction)));
  return server;
}

/** Opens the desk to one agent for one task, on this computer only. */
export async function serve(desk: Desk): Promise<Door> {
  const token = randomBytes(32).toString("base64url");
  const expected = Buffer.from("Bearer " + token);
  const knows = ({ headers }: IncomingMessage) => {
    const given = Buffer.from(headers.authorization ?? "");
    return given.length === expected.length && timingSafeEqual(given, expected);
  };
  const turns = inTurn();
  const http = createServer((request, response) => {
    // A web page can reach local addresses too, but it always says where it is from.
    if (!knows(request) || request.headers.origin) return void response.writeHead(401).end();
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    const server = tools(desk, turns);
    response.on("close", () => {
      Promise.all([transport.close(), server.close()]).catch(() => console.error("Computer control connection didn't close"));
    });
    server
      .connect(transport)
      .then(() => transport.handleRequest(request, response))
      .catch(() => {
        console.error("Computer control request failed");
        if (!response.headersSent) response.writeHead(500);
        response.end();
      });
  });
  await new Promise<void>((resolve, reject) => http.once("error", reject).listen(0, "127.0.0.1", resolve));
  const address = http.address();
  if (!address || typeof address === "string") throw new Error("No address");
  return {
    url: "http://127.0.0.1:" + address.port + "/mcp",
    token,
    close() {
      desk.close();
      http.close();
      http.closeAllConnections();
    },
  };
}
