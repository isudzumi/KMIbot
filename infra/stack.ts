import { CfnOutput, Duration, RemovalPolicy, Stack, type StackProps, TimeZone } from "aws-cdk-lib";
import * as dynamodb from "aws-cdk-lib/aws-dynamodb";
import * as iam from "aws-cdk-lib/aws-iam";
import * as lambda from "aws-cdk-lib/aws-lambda";
import { NodejsFunction, OutputFormat } from "aws-cdk-lib/aws-lambda-nodejs";
import * as logs from "aws-cdk-lib/aws-logs";
import * as s3 from "aws-cdk-lib/aws-s3";
import * as scheduler from "aws-cdk-lib/aws-scheduler";
import { LambdaInvoke } from "aws-cdk-lib/aws-scheduler-targets";
import type { Construct } from "constructs";

export class KmibotStack extends Stack {
  constructor(scope: Construct, id: string, props: StackProps) {
    super(scope, id, props);

    const table = new dynamodb.Table(this, "Table", {
      partitionKey: { name: "pk", type: dynamodb.AttributeType.STRING },
      sortKey: { name: "sk", type: dynamodb.AttributeType.NUMBER },
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
      timeToLiveAttribute: "expiresAt",
      removalPolicy: RemovalPolicy.RETAIN,
    });

    const bucket = new s3.Bucket(this, "Bucket", {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      removalPolicy: RemovalPolicy.RETAIN,
    });

    const createFunction = (name: string, entry: string, options: { memorySize: number; timeout: Duration }) => {
      const fn = new NodejsFunction(this, name, {
        entry,
        runtime: lambda.Runtime.NODEJS_24_X,
        architecture: lambda.Architecture.ARM_64,
        ...options,
        logGroup: new logs.LogGroup(this, `${name}Logs`, {
          retention: logs.RetentionDays.ONE_MONTH,
          removalPolicy: RemovalPolicy.DESTROY,
        }),
        environment: { TABLE_NAME: table.tableName, BUCKET_NAME: bucket.bucketName },
        bundling: { format: OutputFormat.ESM, minify: true, sourceMap: false },
      });
      table.grantReadWriteData(fn);
      // 秘密情報はパラメータストアに手で登録する。CloudFormation は SecureString を作れない
      fn.addToRolePolicy(
        new iam.PolicyStatement({
          actions: ["ssm:GetParameters"],
          resources: [this.formatArn({ service: "ssm", resource: "parameter", resourceName: "kmibot/*" })],
        }),
      );
      return fn;
    };

    const receiver = createFunction("Receiver", "src/receiver.ts", { memorySize: 512, timeout: Duration.seconds(30) });
    const worker = createFunction("Worker", "src/worker.ts", { memorySize: 1769, timeout: Duration.minutes(5) });

    const url = receiver.addFunctionUrl({ authType: lambda.FunctionUrlAuthType.NONE });
    worker.grantInvoke(receiver);
    receiver.addEnvironment("WORKER_NAME", worker.functionName);
    // この言葉で始まる発言にも反応する。空ならメンションだけに反応する
    receiver.addEnvironment("MAGIC_KEYWORD", "");
    worker.addEnvironment("ANSWER_MODEL", "claude-sonnet-5-6");
    worker.addEnvironment("ANSWER_EFFORT", "low");
    worker.addEnvironment("IMAGE_MODEL", "claude-haiku-5-5");
    // 1日1回のくじで話す確率。月に1回くらいになる。0 にすると自分からは話さない
    worker.addEnvironment("SPONTANEOUS_PROBABILITY", "0.033");

    bucket.grantRead(receiver, "images/*");
    bucket.grantDelete(receiver, "images/*");
    bucket.grantRead(worker);
    bucket.grantPut(worker, "images/*");
    bucket.grantDelete(worker, "images/*");

    new scheduler.Schedule(this, "SpontaneousSchedule", {
      description: "10時から22時のどこかで、自発的な発言のくじを引く",
      schedule: scheduler.ScheduleExpression.cron({ minute: "0", hour: "10", timeZone: TimeZone.ASIA_TOKYO }),
      timeWindow: scheduler.TimeWindow.flexible(Duration.hours(12)),
      target: new LambdaInvoke(worker, {
        input: scheduler.ScheduleTargetInput.fromObject({ type: "spontaneous" }),
        retryAttempts: 0,
      }),
    });

    new CfnOutput(this, "WebhookUrl", { value: `${url.url}webhook` });
    new CfnOutput(this, "BucketName", { value: bucket.bucketName });
  }
}
