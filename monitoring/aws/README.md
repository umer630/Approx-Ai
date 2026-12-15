# Approx AI independent monitor on AWS

A small monitor that runs in **your own AWS account**, outside Vercel. If Approx AI, its database or Vercel itself
fails completely, this monitor still runs and still e-mails the administrator.

| Part | AWS service | What it does |
|---|---|---|
| Checker | Lambda (Node.js 22), every 5 min (EventBridge) | DNS, HTTPS certificate, `/api/health` (app, database, migrations, AI fallback), `/api/maintenance` (API), optional Supabase Auth |
| Alerts | SNS topic + your e-mail | One alert per incident, reminders by severity, one recovery e-mail |
| Memory | DynamoDB table (one item) | Which incidents are open, so nothing is sent twice |
| Monitor of the monitor | 2 CloudWatch alarms | E-mail if the checker fails or stops running (APPROX-ERR-012); these work without the checker's code |
| Graphs | CloudWatch metrics `ApproxAI/Monitor` | Up (1/0), Problems, HealthLatency |

Every alert uses a code from [`../error-registry.json`](../error-registry.json) and contains: code and name,
severity, incident ID, affected service, detection time, evidence, probable cause, recommended action and customer
impact. Reminders: Critical at 30 min, 2 h, then every 6 h; High at 2 h, then daily; Medium daily.

It reads only public addresses. It holds no Approx AI secrets and no customer data.

## Deploy it (about 10 minutes, no programming)

You need an AWS account (aws.amazon.com → Create an AWS account). Sign in as an administrator user, not the root
user if you can avoid it. You never give these keys to anyone, including Claude.

1. Download the template: on GitHub open `monitoring/aws/approx-monitor.yaml` → **Download raw file**.
2. AWS Console → choose a region at the top right (any, e.g. **Asia Pacific (Mumbai) ap-south-1**).
3. Search **CloudFormation** → **Create stack** → **With new resources (standard)**.
4. **Choose an existing template** → **Upload a template file** → pick `approx-monitor.yaml` → **Next**.
5. Stack name: `approx-monitor`. Parameters:
   - **AdminEmail**: your administrator address.
   - SiteUrl: leave `https://approx-ai.vercel.app`.
   - ScheduleMinutes: leave `5`.
   - SupabaseUrl / SupabasePublishableKey: optional. Only the **publishable** key, never the secret key.
6. **Next** → **Next** → tick **"I acknowledge that AWS CloudFormation might create IAM resources"** → **Submit**.
7. Wait for **CREATE_COMPLETE** (2–3 minutes).
8. Open your inbox: **"AWS Notification - Subscription Confirmation"** → click **Confirm subscription**.
   No alert can arrive before you click it.

## Test it

- **Immediate check:** AWS Console → **Lambda** → the function named in the stack's Outputs → **Test** → create a test
  event with `{}` → **Test**. The result lists any problems; the log shows `"mails": [...]`.
- **Real alert e-mail:** Lambda → the function → **Configuration → Environment variables → Edit** → set `SITE` to
  `https://approx-ai.vercel.app/__monitor-test-not-a-real-path` → Save → **Test**. The health check fails, and you
  should get an `APPROX-ERR-...` e-mail within a minute. Set `SITE` back to `https://approx-ai.vercel.app` and
  press **Test** twice → you get the **RECOVERED** e-mail.
- **Monitor of the monitor:** CloudWatch → **Alarms** → both `APPROX-ERR-012` alarms should be **OK** after ~30 min.

## Cost (estimate, check your AWS bill)

At the default 5 minutes this is about 8,600 Lambda runs, 8,600 DynamoDB reads and writes, 3 custom metrics,
2 alarms and a few e-mails a month. That is within AWS's free tier for most accounts; outside it, expect a dollar
or two a month. Running every minute multiplies the Lambda and DynamoDB part by five.

## Change or remove it

- Change settings: CloudFormation → `approx-monitor` → **Update** → **Use current template** → change parameters.
- New version of the code: `node monitoring/aws/build.mjs` regenerates `approx-monitor.yaml`; update the stack
  with the new file.
- Remove: CloudFormation → `approx-monitor` → **Delete** (the small state table is kept on purpose).

## SMS (next step, not configured)

SNS can also send SMS, but SMS to Pakistan needs checking first: whether a sender ID is required, current price per
message and spending limits (SNS starts in an SMS sandbox). This is not configured and costs money, so it waits for
your approval after e-mail alerts are confirmed working.
