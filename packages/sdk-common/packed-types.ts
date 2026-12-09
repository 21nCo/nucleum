import { MemotronClient, type GetNodeParams } from "@memotron/sdk";
import { NucleumClient, type GetSessionParams } from "@nucleum/sdk";
import { PointronClient, type ListTasksParams } from "pointron";

/** A TypeScript consumer using only the published export maps and declaration files. */
export async function load(node: GetNodeParams, session: GetSessionParams, tasks: ListTasksParams) {
  return [
    await new MemotronClient().getNode(node),
    await new NucleumClient().getSession(session),
    await new PointronClient().listTasks(tasks)
  ];
}
