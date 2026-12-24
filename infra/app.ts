import { App } from "aws-cdk-lib";
import { KmibotStack } from "./stack.ts";

new KmibotStack(new App(), "Kmibot", {
  env: { region: "ap-northeast-1", account: process.env.CDK_DEFAULT_ACCOUNT },
  description: "LINE bot that talks like a friend and searches the group's history",
});
