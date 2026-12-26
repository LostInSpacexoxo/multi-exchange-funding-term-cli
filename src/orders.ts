import { randomUUID, createHmac } from "node:crypto";
import { RestClient as Gate } from "gateio-api";
import { FuturesClient as Kucoin } from "kucoin-api";
import { CBAdvancedTradeClient } from "coinbase-api";
import { RestClient as Hyper } from "@siebly/hyperliquid-api";
import { DerivativesClient } from "@siebly/kraken-api";
import { FuturesClient as Htx } from "@siebly/htx-api";
import { USDMClient } from "binance";
import { RestClientV5 } from "bybit-api";
import { RestClient as Okx } from "okx-api";
import { RestClientV2 } from "bitget-api";
import type { Venue } from "./analytics.js";

export const notice =
  "Hyperliquid SDK attempts SIEBLY referral on trading actions and applies a 0.1% builder fee when approved. A main wallet may auto-approve in the background.";
export function template(
  venue: Venue,
  symbol: string,
  buy: boolean,
  size: string,
  price: string,
) {
  const side = buy ? ("buy" as const) : ("sell" as const);
  const upper = buy ? ("BUY" as const) : ("SELL" as const);
  switch (venue) {
    case "gateio":
      return {
        venue,
        method: "submitFuturesOrder",
        payload: {
          settle: "usdt",
          contract: symbol,
          size: buy ? +size : -size,
          price,
          tif: "gtc",
        },
      } as const;
    case "kucoin":
      return {
        venue,
        method: "submitOrder",
        payload: {
          symbol,
          clientOid: randomUUID(),
          side,
          type: "limit",
          leverage: 1,
          size: +size,
          price,
          timeInForce: "GTC",
        },
      } as const;
    case "coinbase":
      return {
        venue,
        method: "submitOrder",
        payload: {
          product_id: symbol,
          side: upper,
          order_configuration: {
            limit_limit_gtc: {
              base_size: size,
              limit_price: price,
              post_only: false,
            },
          },
        },
      } as const;
    case "hyperliquid":
      return {
        venue,
        method: "submitOrder",
        payload: {
          orders: [
            {
              a: symbol,
              b: buy,
              p: price,
              s: size,
              r: false,
              t: { limit: { tif: "Gtc" as const } },
            },
          ],
        },
      };
    case "kraken":
      return {
        venue,
        method: "submitOrder",
        payload: {
          symbol,
          side,
          orderType: "lmt",
          size: +size,
          limitPrice: +price,
        },
      } as const;
    case "htx":
      return {
        venue,
        method: "submitLinearSwapIsolatedOrder",
        payload: {
          contract_code: symbol,
          direction: side,
          volume: +size,
          lever_rate: 1,
          offset: "open",
          order_price_type: "limit",
          price,
        },
      } as const;
    case "binance":
      return {
        venue,
        method: "submitNewOrder",
        payload: {
          symbol,
          side: upper,
          type: "LIMIT",
          timeInForce: "GTC",
          quantity: +size,
          price: +price,
        },
      } as const;
    case "bybit":
      return {
        venue,
        method: "submitOrder",
        payload: {
          category: "linear",
          symbol,
          side: buy ? "Buy" : "Sell",
          orderType: "Limit",
          qty: size,
          price,
          timeInForce: "GTC",
        },
      } as const;
    case "okx":
      return {
        venue,
        method: "submitOrder",
        payload: {
          instId: symbol,
          tdMode: "cross",
          side,
          ordType: "limit",
          sz: size,
          px: price,
        },
      } as const;
    case "bitget":
      return {
        venue,
        method: "futuresSubmitOrder",
        payload: {
          productType: "USDT-FUTURES",
          symbol,
          marginCoin: "USDT",
          marginMode: "isolated",
          side,
          orderType: "limit",
          size,
          price,
          force: "gtc",
        },
      } as const;
  }
}
export type Order = ReturnType<typeof template>;
const tracing = () =>
  Object.entries(process.env).some(
    ([k, v]) => v && /TRACE$|^NODE_DEBUG$|^DEBUG$/i.test(k),
  );
const traceAtLoad = tracing();
export function credentials(venue: Venue) {
  if (traceAtLoad || tracing())
    throw Error("Disable SDK tracing and debug logging before live use");
  const required = (key: string) => {
    const name = venue.toUpperCase() + "_" + key;
    const value = process.env[name];
    if (!value?.trim()) throw Error("Missing " + name);
    return value;
  };
  const apiKey = venue === "hyperliquid" ? "" : required("API_KEY");
  const apiSecret =
    venue === "hyperliquid" ? required("PRIVATE_KEY") : required("API_SECRET");
  const apiPass = ["kucoin", "okx", "bitget"].includes(venue)
    ? required("API_PASSPHRASE")
    : undefined;
  return { apiKey, apiSecret, apiPass };
}
type Keys = ReturnType<typeof credentials>;
const network = { timeout: 12000, maxRedirects: 0 };
export function receipt(
  keys: Keys,
  venue: Venue,
  instrument: string,
  id: string,
) {
  return createHmac("sha256", keys.apiSecret)
    .update(JSON.stringify([keys.apiKey, venue, instrument, id]))
    .digest("hex");
}
function orderId(id: unknown) {
  if (
    (typeof id === "number" && !Number.isSafeInteger(id)) ||
    !["number", "string"].includes(typeof id) ||
    !/^[a-zA-Z0-9_-]{1,100}$/.test(String(id))
  )
    throw Error("Invalid order ID");
  return String(id);
}
export async function submit(order: Order, keys: Keys) {
  const { apiKey, apiSecret, apiPass } = keys,
    auth = { apiKey, apiSecret };
  // Some SDKs inject attribution into the supplied object.
  const o = structuredClone(order);
  switch (o.venue) {
    case "gateio":
      return orderId(
        (await new Gate(auth, network).submitFuturesOrder(o.payload)).id,
      );
    case "kucoin":
      return orderId(
        (
          await new Kucoin(
            { ...auth, apiPassphrase: apiPass },
            network,
          ).submitOrder(o.payload)
        ).data.orderId,
      );
    case "coinbase": {
      const r = await new CBAdvancedTradeClient(auth, network).submitOrder(
        o.payload,
      );
      if (r.success) return orderId(r.success_response?.order_id);
      break;
    }
    case "hyperliquid": {
      const r = await new Hyper({ privateKey: apiSecret }, network).submitOrder(
        o.payload,
      );
      if (r.status === "ok") {
        const s = r.response.data.statuses[0];
        if ("resting" in s) return orderId(s.resting.oid);
        if ("filled" in s) return orderId(s.filled.oid);
      }
      break;
    }
    case "kraken": {
      const { sendStatus: s } = await new DerivativesClient(
        auth,
        network,
      ).submitOrder(o.payload);
      if (["placed", "partiallyFilled", "filled"].includes(s.status))
        return orderId(s.order_id);
      break;
    }
    case "htx": {
      const r = await new Htx(auth, network).submitLinearSwapIsolatedOrder(
        o.payload,
      );
      if (r.status === "ok")
        return orderId(r.data.order_id_str ?? r.data.order_id);
      break;
    }
    case "binance":
      return orderId(
        (
          await new USDMClient(
            { api_key: apiKey, api_secret: apiSecret },
            network,
          ).submitNewOrder(o.payload)
        ).orderId,
      );
    case "bybit": {
      const r = await new RestClientV5(
        { key: apiKey, secret: apiSecret },
        network,
      ).submitOrder(o.payload);
      if (r.retCode === 0) return orderId(r.result.orderId);
      break;
    }
    case "okx": {
      const [r] = await new Okx(keys, network).submitOrder(o.payload);
      if (String(r.sCode) === "0") return orderId(r.ordId);
      break;
    }
    case "bitget": {
      const r = await new RestClientV2(keys, network).futuresSubmitOrder(
        o.payload,
      );
      if (r.code === "00000") return orderId(r.data.orderId);
      break;
    }
  }
  throw Error("Order not acknowledged");
}

export async function cancel(
  venue: Venue,
  symbol: string,
  id: string,
  keys: Keys,
) {
  const { apiKey, apiSecret, apiPass } = keys,
    auth = { apiKey, apiSecret };
  orderId(id);
  switch (venue) {
    case "gateio": {
      const r = await new Gate(auth, network).cancelFuturesOrder({
        settle: "usdt",
        order_id: id,
      });
      return String(r.id) === id && r.finish_as === "cancelled";
    }
    case "kucoin":
      return (
        await new Kucoin(
          { ...auth, apiPassphrase: apiPass },
          network,
        ).cancelOrderById({ orderId: id })
      ).data.cancelledOrderIds.includes(id);
    case "coinbase":
      return (
        await new CBAdvancedTradeClient(auth, network).cancelOrders({
          order_ids: [id],
        })
      ).results.some((r) => r.order_id === id && r.success);
    case "hyperliquid": {
      if (!Number.isSafeInteger(+id)) return false;
      const r = await new Hyper(
        { privateKey: apiSecret },
        network,
      ).cancelOrders({ cancels: [{ a: symbol, o: +id }] });
      return r.status === "ok" && r.response.data.statuses[0] === "success";
    }
    case "kraken":
      return (
        (
          await new DerivativesClient(auth, network).cancelOrder({
            order_id: id,
          })
        ).cancelStatus.status === "cancelled"
      );
    case "htx":
      return (
        await new Htx(auth, network).cancelLinearSwapIsolatedOrder({
          contract_code: symbol,
          order_id: id,
        })
      ).data.successes
        .split(",")
        .includes(id);
    case "binance": {
      const r = await new USDMClient(
        { api_key: apiKey, api_secret: apiSecret },
        network,
      ).cancelOrder({ symbol, orderId: id });
      return String(r.orderId) === id && r.status === "CANCELED";
    }
    case "bybit": {
      const r = await new RestClientV5(
        { key: apiKey, secret: apiSecret },
        network,
      ).cancelOrder({ category: "linear", symbol, orderId: id });
      return r.retCode === 0 && r.result.orderId === id;
    }
    case "okx": {
      const [r] = await new Okx(keys, network).cancelOrder({
        instId: symbol,
        ordId: id,
      });
      return String(r.sCode) === "0" && r.ordId === id;
    }
    case "bitget": {
      const r = await new RestClientV2(keys, network).futuresCancelOrder({
        productType: "USDT-FUTURES",
        symbol,
        orderId: id,
        marginCoin: "USDT",
      });
      return r.code === "00000" && r.data.orderId === id;
    }
  }
}
