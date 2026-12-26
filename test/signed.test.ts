import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes, generateKeyPairSync } from "node:crypto";
import nock from "nock";
import { submit, template } from "../src/orders.js";
import { venues, fixture } from "../src/index.js";

nock.disableNetConnect();
const generate = () => randomBytes(32).toString("base64");
for (const venue of venues)
  test(venue + " signs and retains SDK attribution", async () => {
    const apiSecret =
      venue === "coinbase"
        ? generateKeyPairSync("ec", { namedCurve: "prime256v1" })
            .privateKey.export({ type: "pkcs8", format: "pem" })
            .toString()
        : venue === "hyperliquid"
          ? "0x" + randomBytes(32).toString("hex")
          : generate();
    const keys = { apiKey: generate(), apiSecret, apiPass: generate() };
    let attributed = false,
      referral = false;
    nock(/https:\/\/.+/)
      .persist()
      .post(/.*/)
      .reply(function (uri, body) {
        const h = this.req.headers;
        const data =
          typeof body === "string"
            ? Object.fromEntries(new URLSearchParams(body))
            : JSON.parse(JSON.stringify(body));
        const query = new URLSearchParams(uri.split("?")[1]);
        switch (venue) {
          case "gateio":
            attributed = !!h.sign && h["x-gate-channel-id"] === "gateapinode";
            break;
          case "kucoin":
            attributed =
              !!h["kc-api-sign"] &&
              !!h["kc-api-partner-sign"] &&
              h["kc-api-partner"] === "NODESDKFUTURES";
            break;
          case "coinbase":
            attributed =
              !!h.authorization && data.client_order_id?.startsWith("cbnode");
            break;
          case "kraken":
            attributed = !!h.authent && data.broker === "AA56 N84G TOOP ELJQ";
            break;
          case "htx":
            attributed =
              !!query.get("Signature") && data.channel_code === "AA8568bd0c";
            break;
          case "binance":
            attributed =
              !!query.get("signature") &&
              !!query.get("newClientOrderId")?.startsWith("x-AmC1cKnh");
            break;
          case "bybit":
            attributed =
              !!h["x-bapi-sign"] && h["x-referer"] === "bybitapinode";
            break;
          case "okx":
            attributed =
              !!h["ok-access-sign"] && data.tag === "159881cb7207BCDE";
            break;
          case "bitget":
            attributed =
              !!h["access-sign"] && h["x-channel-api-code"] === "hbnni";
            break;
          case "hyperliquid":
            if (data.action?.type === "setReferrer")
              referral = !!data.signature && data.action.code === "SIEBLY";
            if (data.action?.type === "order")
              attributed =
                !!data.signature &&
                data.action.builder?.b ===
                  "0x72f1ad41b790228c4bc4c08eb1e007bf6e4448c2" &&
                data.action.builder.f === 100;
        }
        const id = "123";
        switch (venue) {
          case "gateio":
            return [200, { id: 123 }];
          case "kucoin":
            return [200, { code: "200000", data: { orderId: id } }];
          case "coinbase":
            return [200, { success: true, success_response: { order_id: id } }];
          case "hyperliquid":
            if (data.type === "allPerpMetas")
              return [200, [{ universe: [{ name: "BTC", szDecimals: 5 }] }]];
            if (data.type === "spotMeta")
              return [200, { tokens: [], universe: [] }];
            if (data.type === "perpDexs") return [200, [null]];
            if (data.type === "userRole") return [200, { role: "user" }];
            if (data.type === "maxBuilderFee") return [200, 100];
            if (data.type === "meta")
              return [200, { universe: [{ name: "BTC", szDecimals: 5 }] }];
            if (data.action?.type === "setReferrer")
              return [200, { status: "ok", response: { type: "default" } }];
            return [
              200,
              {
                status: "ok",
                response: {
                  type: "order",
                  data: { statuses: [{ resting: { oid: 123 } }] },
                },
              },
            ];
          case "kraken":
            return [
              200,
              {
                result: "success",
                sendStatus: { status: "placed", order_id: id },
              },
            ];
          case "htx":
            return [200, { status: "ok", data: { order_id_str: id } }];
          case "binance":
            return [200, { orderId: 123 }];
          case "bybit":
            return [200, { retCode: 0, result: { orderId: id } }];
          case "okx":
            return [
              200,
              { code: "0", msg: "", data: [{ ordId: id, sCode: "0" }] },
            ];
          case "bitget":
            return [200, { code: "00000", data: { orderId: id } }];
        }
      });
    try {
      const order = template(
        venue,
        venue === "coinbase"
          ? "BTC-PERP-INTX"
          : fixture(venue, "BTC/USDT").instrument,
        true,
        "1",
        "60000",
      );
      assert.equal(await submit(order, keys), "123");
      assert.ok(attributed);
      if (venue === "hyperliquid") assert.ok(referral);
    } finally {
      nock.cleanAll();
    }
  });
