import { GetParametersCommand, SSMClient } from "@aws-sdk/client-ssm";

export interface Secrets {
  lineAccessToken: string;
  lineChannelSecret: string;
  anthropicApiKey: string;
  /** 未設定のあいだは、どのグループにも反応しない */
  allowedGroupId: string | undefined;
}

const CACHE_MS = 5 * 60 * 1000;
const PREFIX = "/kmibot";
const ssm = new SSMClient({});
let cache: { at: number; secrets: Secrets } | undefined;

export async function loadSecrets(): Promise<Secrets> {
  if (cache && Date.now() - cache.at < CACHE_MS) return cache.secrets;
  const { Parameters = [] } = await ssm.send(
    new GetParametersCommand({
      Names: ["line-access-token", "line-channel-secret", "anthropic-api-key", "allowed-group-id"].map((n) => `${PREFIX}/${n}`),
      WithDecryption: true,
    }),
  );
  const values = new Map(Parameters.map((p) => [p.Name, p.Value]));
  const required = (name: string): string => {
    const value = values.get(`${PREFIX}/${name}`);
    if (!value) throw new Error(`パラメータストアに ${PREFIX}/${name} がありません`);
    return value;
  };
  const secrets = {
    lineAccessToken: required("line-access-token"),
    lineChannelSecret: required("line-channel-secret"),
    anthropicApiKey: required("anthropic-api-key"),
    allowedGroupId: values.get(`${PREFIX}/allowed-group-id`),
  };
  cache = { at: Date.now(), secrets };
  return secrets;
}
