import { spawn } from "node:child_process";
import { Socket } from "node:net";

/**
 * Agents run in process groups of their own, so they would go on, and go on changing files, if this
 * process were killed outright. This small helper outlives it by a moment: when the pipe to it closes,
 * for whatever reason, it ends the groups it was told about and then itself.
 */
const script = `
ids=" "
while read -r op id; do
  case "$op" in
    +) ids="$ids$id " ;;
    -) case "$ids" in *" $id "*) ids="\${ids%% $id *} \${ids#* $id }" ;; esac ;;
  esac
done
[ -z "\${ids# }" ] && exit 0
for id in $ids; do kill -s TERM -- "-$id" 2>/dev/null; done
sleep 1
for id in $ids; do kill -s KILL -- "-$id" 2>/dev/null; done
exit 0
`;

let pipe: Socket | undefined;

function open(): Socket | undefined {
  if (pipe?.writable) return pipe;
  const helper = spawn("/bin/sh", ["-c", script], { detached: true, stdio: ["pipe", "ignore", "ignore"], env: { PATH: "/usr/bin:/bin" } });
  helper.on("error", () => console.error("Agents can’t be watched"));
  const { stdin } = helper;
  if (!(stdin instanceof Socket)) return;
  stdin.on("error", () => (pipe = undefined));
  // Neither may keep a program open that has nothing left to do.
  helper.unref();
  stdin.unref();
  return (pipe = stdin);
}

/** Has a process group ended should this process die first. Call the result once the group is gone. */
export function guard(id: number | undefined): () => void {
  if (!id || process.platform === "win32") return () => undefined;
  const helper = open();
  helper?.write("+ " + id + "\n");
  return () => void (helper?.writable && helper.write("- " + id + "\n"));
}
