import { execIn } from "../writes/actions";

/** mongosh takes some 150 MB of mongod's own memory limit, and going over it kills the database. */
export const ROOM_MB = 200;

/** Shell that ends with {"lowMemory":true} where the container has too little left to run mongosh. */
export const CHECK_ROOM = `
v2=/sys/fs/cgroup/memory
v1=/sys/fs/cgroup/memory/memory
for files in "$v2.max $v2.current $v2.stat" "$v1.limit_in_bytes $v1.usage_in_bytes $v1.stat"; do
  [ -r "\${files%% *}" ] || continue
  awk '
    FILENAME ~ /(max|limit_in_bytes)$/ { limit = $1 }
    FILENAME ~ /(current|usage_in_bytes)$/ { used = $1 }
    $1 ~ /^(in)?active_file$/ { cache += $2 }
    END { exit limit != "max" && limit - used + cache < ${ROOM_MB}e6 }
  ' $files || { echo '{"lowMemory":true}'; exit 0; }
done
`;

/** False when it cannot be read: the terminal then says itself what is wrong. */
export async function lacksRoomForMongosh(namespace: string, pod: string): Promise<boolean> {
  try {
    const output = await execIn(namespace, pod, "mongod", ["sh", "-ec", CHECK_ROOM]);

    return output.includes("lowMemory");
  } catch {
    return false;
  }
}
