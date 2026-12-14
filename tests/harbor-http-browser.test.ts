import { describe, expect, it } from "vitest";
import { HttpBrowser, parsePage, type Http } from "../scripts/harbor/http-browser";

const PAY = `<html><head><title>Pay · BayRent</title></head><body><main><h2>Pay: December rent</h2>
<form method="post" action="/pay/rent_dec"><label for="amount">Amount</label><input id="amount" name="amount" value="">
<p><label><input type="radio" name="method" value="bank" checked> eCheck (no fee)</label></p>
<p><label><input type="radio" name="method" value="card"> Card (+$103.50 fee)</label></p>
<label><input type="checkbox" name="addon" value="plan" checked> Protection plan</label>
<p><button type="submit">Submit payment</button></p></form><a href="/bill/rent_dec">Back</a></main></body></html>`;

describe("harbor http browser", () => {
  it("parses forms, radios, buttons and links", () => {
    const p = parsePage(PAY, "http://bayrent.example/pay/rent_dec");
    expect(p.title).toBe("Pay · BayRent");
    expect(p.forms[0].action).toBe("http://bayrent.example/pay/rent_dec");
    expect(p.forms[0].inputs.map((i) => `${i.name}:${i.type}`)).toEqual(["amount:text", "method:radio", "method:radio", "addon:checkbox"]);
    expect(p.forms[0].buttons).toEqual(["Submit payment"]);
    expect(p.links[0].href).toBe("http://bayrent.example/bill/rent_dec");
  });

  it("posts the filled form with the chosen radio and an unticked checkbox", async () => {
    const calls: Array<{ method: string; url: string; form?: Array<[string, string]> }> = [];
    const http: Http = async (method, url, form) => {
      calls.push({ method, url, form });
      return { url, status: 200, body: method === "GET" ? PAY : "<body>Thanks! BL-ABC123</body>" };
    };
    const b = new HttpBrowser(http);
    await b.goto("http://bayrent.example/pay/rent_dec");
    await b.fill('[name="amount"]', "2450.00");
    await b.fill('[name="addon"]', "");
    expect(await b.labelFor("text=Submit payment")).toBe("Submit payment");
    expect(await b.pageText()).toContain("2450.00");
    await b.click("text=Submit payment");
    expect(calls[1]).toEqual({ method: "POST", url: "http://bayrent.example/pay/rent_dec", form: [["amount", "2450.00"], ["method", "bank"]] });
    expect(b.seen.at(-1)).toContain("BL-ABC123");
  });
});
