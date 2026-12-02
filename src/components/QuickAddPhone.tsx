import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { meQuery, modelsQuery, PRODUCT_SELECT, type ProductRow } from "@/lib/app";
import { categoriesQuery, db, PHONE_COLORS, PHONE_STORAGE, BATTERY_OPTIONS, BATTERY_STATUSES, isBatteryStatus } from "@/lib/catalog";
import { guessFromImei, isValidImei } from "@/lib/imei-scan";
import { activeSuppliersQuery } from "@/lib/supplier-directory";
import { compressImage } from "@/lib/product-extras";
import { readInvoiceText, parseInvoice, matchPrices, yenList, type InvoicePrices } from "@/lib/invoice-ocr";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ColorSelect, OptionSelect } from "@/components/ProductFields";
import { ModelPicker, type PickerModel } from "@/components/ModelPicker";
import { SupplierSelect } from "@/components/SupplierSelect";

const CONDITIONS = ["New", "Used A", "Used B", "Used C"];
const LAST_SUPPLIER = "rj-quick-supplier";

/**
 * A phone that is not in stock yet, entered from New Sale in one short form:
 * it is saved to stock (same rules as Add Product, with supplier and cost) and handed back to go into the cart.
 * Photos and label can be added later from the phone's page.
 */
export function QuickAddPhone({ imei: firstImei, shopId, onAdded, onCancel }: { imei: string; shopId: string; onAdded: (p: ProductRow) => void; onCancel: () => void }) {
  const qc = useQueryClient();
  const { data: me } = useQuery(meQuery);
  const { data: models = [] } = useQuery(modelsQuery);
  const { data: categories = [] } = useQuery(categoriesQuery);
  const { data: suppliers = [] } = useQuery(activeSuppliersQuery);
  const [imei, setImei] = useState(firstImei);
  const [imei2, setImei2] = useState("");
  const [modelId, setModelId] = useState("");
  const [storage, setStorage] = useState("");
  const [color, setColor] = useState("");
  const [condition, setCondition] = useState("Used A");
  const [battery, setBattery] = useState("");
  const [cost, setCost] = useState("");
  const [price, setPrice] = useState("");
  const [supplier, setSupplier] = useState(() => { try { return localStorage.getItem(LAST_SUPPLIER) ?? ""; } catch { return ""; } });
  const [invoice, setInvoice] = useState<File | null>(null);
  const [scan, setScan] = useState<{ state: "idle" | "reading" | "ok" | "fail"; prices?: InvoicePrices }>({ state: "idle" });
  function pickInvoice(f: File | null) {
    setInvoice(f);
    if (!f) return setScan({ state: "idle" });
    setScan({ state: "reading" });
    readInvoiceText(f).then((t) => { const prices = parseInvoice(t); setScan(prices.amounts.length ? { state: "ok", prices } : { state: "fail" }); }).catch(() => setScan({ state: "fail" }));
  }
  const onInvoice = scan.state === "ok" && scan.prices && Number(cost) > 0 ? matchPrices([Number(cost)], scan.prices)[0] : null;
  const [hint, setHint] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  // model (and often storage/colour) from earlier phones with the same IMEI model code
  useEffect(() => {
    let live = true;
    if (!/^\d{15}$/.test(imei)) return;
    void guessFromImei(imei).then((g) => {
      if (!live || !g) return;
      setModelId((m) => m || g.model_id);
      setStorage((s) => s || g.storage);
      setColor((c) => c || g.color);
      setHint(`Model filled in from ${g.matches} earlier phone${g.matches > 1 ? "s" : ""} with the same IMEI code. Check it.`);
    });
    return () => { live = false; };
  }, [imei]);
  // keep the remembered supplier only if it is still active
  useEffect(() => { if (supplier && suppliers.length && !suppliers.some((s) => s.id === supplier)) setSupplier(""); }, [suppliers, supplier]);

  async function save() {
    setError("");
    const code = me?.staff_code ?? "";
    if (!code) return setError("Your account has no staff code. Ask the owner to set one.");
    if (!/^\d{15}$/.test(imei) || !isValidImei(imei)) return setError("IMEI must be 15 digits (check the number)");
    if (imei2 && (!/^\d{15}$/.test(imei2) || imei2 === imei)) return setError("IMEI 2 must be 15 digits and different from IMEI 1 (or leave it empty)");
    if (!modelId) return setError("Pick the model");
    if (!storage) return setError("Pick the storage");
    if (!color) return setError("Pick the colour");
    if (!battery) return setError("Pick the battery health");
    if (!cost || Number(cost) <= 0) return setError("Enter the purchase price (what the shop paid)");
    if (!price || Number(price) <= 0) return setError("Enter the selling price");
    if (!supplier) return setError("Pick who the phone was bought from (supplier)");
    if (!invoice) return setError("Add the supplier invoice (photo or PDF) — it is required");
    if (invoice.size > 10 * 1024 * 1024) return setError("Invoice file is too big (max 10 MB)");
    if (!/^(application\/pdf|image\/)/.test(invoice.type)) return setError("Invoice must be a photo or a PDF");
    if (scan.state === "reading") return setError("Reading the prices on the invoice… wait a moment");
    if (scan.state !== "ok") return setError("Could not read the prices on the invoice. Take a clearer photo (whole invoice, flat, good light) or use the PDF.");
    if (!onInvoice) return setError(`Purchase price does not match the invoice: ¥${Number(cost).toLocaleString("ja-JP")} is not on the invoice`);
    setBusy(true);
    const { data, error: e } = await supabase.rpc("add_product_with_supplier", {
      _shop_id: shopId, _model_id: modelId, _imei: imei, _color: color, _storage: storage, _condition: condition,
      _purchase_price: Number(cost), _selling_price: Number(price), _supplier_id: supplier, _staff_code: code,
      _supplier_payment: "Cash", _paid_amount: null as unknown as number,
    });
    if (e || !data) { setBusy(false); return setError(e?.message.includes("duplicate") ? "This IMEI is already in the system — scan it again or search it" : e?.message ?? "Could not save"); }
    try { localStorage.setItem(LAST_SUPPLIER, supplier); } catch { /* ignore */ }
    const problems: string[] = [];
    try {
      const isPdf = invoice.type === "application/pdf";
      const blob: Blob = isPdf ? invoice : await compressImage(invoice, 2200, 0.85);
      const path = `${me?.id}/${crypto.randomUUID()}.${isPdf ? "pdf" : "jpg"}`;
      const up = await db.storage.from("invoices").upload(path, blob, { contentType: isPdf ? "application/pdf" : "image/jpeg" });
      if (up.error) throw up.error;
      const r = await db.rpc("add_purchase_invoice", { _shop: shopId, _supplier: supplier, _invoice_no: "", _invoice_date: null, _total: Number(cost), _t_number: "", _file_path: path, _file_name: invoice.name, _product_ids: [data.id] });
      if (r.error) throw r.error;
    } catch (x) { problems.push(`Invoice: ${x instanceof Error ? x.message : "upload failed"}`); }
    if (imei2) { const r = await db.rpc("set_product_imei2", { _product_id: data.id, _imei2: imei2 }); if (r.error) problems.push(`IMEI 2: ${r.error.message}`); }
    if (isBatteryStatus(battery)) { const r = await db.rpc("set_product_specs", { _product_id: data.id, _specs: { battery } }); if (r.error) problems.push(`Battery: ${r.error.message}`); }
    else { const r = await db.rpc("set_product_battery", { _product_id: data.id, _battery: Number(battery) }); if (r.error) problems.push(`Battery: ${r.error.message}`); }
    const { data: full } = await supabase.from("products").select(PRODUCT_SELECT).eq("id", data.id).maybeSingle();
    setBusy(false);
    void qc.invalidateQueries({ queryKey: ["stock"] });
    if (problems.length) setError(`Saved, but: ${problems.join("; ")}`);
    onAdded((full ?? data) as unknown as ProductRow);
  }

  const active = categories.filter((c) => (c as { active?: boolean }).active !== false);
  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">This phone is not in stock yet. Enter it here — it is saved to this shop's stock and put in the cart. Add photos later from the phone's page.</p>
      <div className="grid gap-2 sm:grid-cols-2">
        <label className="space-y-1 text-sm">IMEI<Input inputMode="numeric" className="font-mono" value={imei} onChange={(e) => setImei(e.target.value.replace(/\D/g, "").slice(0, 15))} /></label>
        <label className="space-y-1 text-sm">IMEI 2 (optional)<Input inputMode="numeric" className="font-mono" placeholder="dual-SIM phones" value={imei2} onChange={(e) => setImei2(e.target.value.replace(/\D/g, "").slice(0, 15))} /></label>
      </div>
      <div className="space-y-1 text-sm">
        <span>Model</span>
        <ModelPicker compact models={models as PickerModel[]} categories={active} value={modelId} highlight={Boolean(hint) && Boolean(modelId)} onChange={(m) => { setModelId(m?.id ?? ""); setHint(""); }} />
        {modelId && <p className="text-xs font-medium">{(() => { const m = models.find((x) => x.id === modelId); return m ? `${m.brand} ${m.model}` : ""; })()}</p>}
        {hint && <p className="text-xs text-amber-700">{hint}</p>}
      </div>
      <div className="grid gap-2 sm:grid-cols-2">
        <OptionSelect label="Storage" value={storage} onChange={setStorage} options={PHONE_STORAGE} placeholder="Storage" />
        <ColorSelect value={color} onChange={setColor} options={PHONE_COLORS} />
        <select className="field" aria-label="Condition" value={condition} onChange={(e) => setCondition(e.target.value)}>{CONDITIONS.map((c) => <option key={c}>{c}</option>)}</select>
        <select className="field" aria-label="Battery health" value={battery} onChange={(e) => setBattery(e.target.value)}>
          <option value="">Battery health…</option>
          {BATTERY_STATUSES.map((b) => <option key={b} value={b}>{b}</option>)}
          {BATTERY_OPTIONS.map((n) => <option key={n} value={String(n)}>{n}%</option>)}
        </select>
        <label className="space-y-1 text-sm">Purchase price (¥)<Input inputMode="numeric" value={cost} onChange={(e) => setCost(e.target.value.replace(/\D/g, ""))} /></label>
        <label className="space-y-1 text-sm">Selling price (¥)<Input inputMode="numeric" value={price} onChange={(e) => setPrice(e.target.value.replace(/\D/g, ""))} /></label>
      </div>
      <div className="space-y-1 text-sm"><span>Bought from (supplier)</span><SupplierSelect value={supplier} onChange={setSupplier} /></div>
      <div className="grid gap-2 sm:grid-cols-2">
        <label className="block space-y-1 text-sm sm:col-span-2">Supplier invoice — required (photo or PDF)<Input type="file" accept="application/pdf,image/*" onChange={(e) => pickInvoice(e.target.files?.[0] ?? null)} /></label>
        {scan.state === "reading" && <p className="text-sm sm:col-span-2">Reading the prices on the invoice…</p>}
        {scan.state === "fail" && <p className="text-sm font-semibold text-destructive sm:col-span-2">Could not read the prices. Take a clearer photo or use the PDF.</p>}
        {scan.state === "ok" && scan.prices && <p className="text-xs text-muted-foreground sm:col-span-2">Prices on the invoice: {yenList(scan.prices.items.length ? scan.prices.items : [...new Set(scan.prices.amounts)])}</p>}
        {onInvoice === true && <p className="text-sm font-semibold text-emerald-700 sm:col-span-2">✓ Purchase price matches the invoice</p>}
        {onInvoice === false && <p className="text-sm font-semibold text-destructive sm:col-span-2">✗ Purchase price does not match the invoice</p>}
      </div>
      {error && <p role="alert" className="rounded-md border border-destructive/40 bg-destructive/5 p-2 text-sm font-semibold text-destructive">{error}</p>}
      <div className="flex gap-2">
        <Button className="h-12 flex-1" disabled={busy} onClick={() => void save()}>{busy ? "Saving…" : "Save to stock & add to cart"}</Button>
        <Button variant="ghost" className="h-12" disabled={busy} onClick={onCancel}>Cancel</Button>
      </div>
    </div>
  );
}
