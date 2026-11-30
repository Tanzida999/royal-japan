import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { meQuery, modelsQuery, type ProductRow } from "@/lib/app";
import { useNavigate } from "@tanstack/react-router";
import { db, PHONE_COLORS, PHONE_STORAGE, COMPUTER_DISK, BATTERY_OPTIONS } from "@/lib/catalog";
import { toHalfWidth } from "@/lib/imei-scan";
import { ColorSelect, OptionSelect } from "@/components/ProductFields";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";

const CONDITIONS = ["New", "Used A", "Used B", "Used C"];

/** Fix wrong details of a product (model, colour, storage, IMEI, price, battery). Changes are logged. */
export function EditProduct({ product, onClose, onSaved }: { product: ProductRow; onClose: () => void; onSaved?: () => void }) {
  const qc = useQueryClient();
  const { data: models = [] } = useQuery(modelsQuery);
  const current = models.find((m) => m.id === product.model_id);
  const [brand, setBrand] = useState(current?.brand ?? product.models?.brand ?? "");
  const [modelId, setModelId] = useState(product.model_id ?? "");
  const [imei, setImei] = useState(product.imei);
  const [color, setColor] = useState(product.color ?? "");
  const [storage, setStorage] = useState(product.storage ?? "");
  const [condition, setCondition] = useState(product.condition ?? "New");
  const [price, setPrice] = useState(String(product.selling_price ?? ""));
  const [battery, setBattery] = useState(product.battery_health ? String(product.battery_health) : "");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const navigate = useNavigate();
  const { data: me } = useQuery(meQuery);
  const isOwner = me?.role === "owner";
  // owner only: cost (purchase price)
  const { data: cost } = useQuery({
    queryKey: ["product-cost", product.id],
    enabled: isOwner,
    queryFn: async () => {
      const { data } = await db.from("product_costs").select("purchase_price").eq("product_id", product.id).maybeSingle();
      return (data as { purchase_price: number } | null)?.purchase_price ?? null;
    },
  });
  const [costText, setCostText] = useState<string | null>(null);
  const costValue = costText ?? (cost != null ? String(cost) : "");
  const [deleting, setDeleting] = useState(false);
  const [reason, setReason] = useState("");

  async function remove() {
    if (!window.confirm(`Delete ${product.product_code} permanently?\n\nUse this only for a product added by mistake. A copy is kept in the Activity log.`)) return;
    setBusy(true); setError("");
    const { error: e } = await db.rpc("delete_product", { _product_id: product.id, _reason: reason });
    setBusy(false);
    if (e) return setError(/delete_product|schema cache/.test(e.message) ? "Ask the developer to run the latest database update." : e.message);
    await Promise.all(["stock", "register", "find-products", "double-entries"].map((k) => qc.invalidateQueries({ queryKey: [k] })));
    onClose();
    void navigate({ to: "/stock" });
  }
  const brands = [...new Set(models.map((m) => m.brand))];
  const isComputer = /^[A-Z]/i.test(product.imei) && !/^\d{15}$/.test(product.imei);

  async function save() {
    setBusy(true); setError("");
    const { error } = await db.rpc("update_product_details", {
      _id: product.id, _imei: imei, _model_id: modelId, _color: color, _storage: storage,
      _condition: condition, _selling_price: Number(price), _battery: battery ? Number(battery) : null,
    });
    if (error) { setBusy(false); return setError(error.message.includes("update_product_details") ? "Ask the owner to run the latest database update." : error.message); }
    if (isOwner && costText !== null && costText !== "" && Number(costText) !== cost) {
      const { error: ce } = await db.rpc("set_product_cost", { _product_id: product.id, _purchase_price: Number(costText) });
      if (ce) { setBusy(false); return setError(`Details saved, but cost not saved: ${ce.message}`); }
      await qc.invalidateQueries({ queryKey: ["product-cost", product.id] });
    }
    setBusy(false);
    await Promise.all(["product", "stock", "register", "product-extra", "find-products"].map((k) => qc.invalidateQueries({ queryKey: [k] })));
    onSaved?.();
    onClose();
  }

  return (
    <Dialog open onOpenChange={(o) => { if (!o && !busy) onClose(); }}>
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <DialogTitle>Edit product {product.product_code}</DialogTitle>
        <label className="space-y-1 text-sm">IMEI / serial
          <Input value={imei} maxLength={40} autoComplete="off" onChange={(e) => setImei(toHalfWidth(e.target.value).toUpperCase().replace(/[^A-Z0-9-]/g, ""))} />
        </label>
        <div className="grid grid-cols-2 gap-2">
          <label className="space-y-1 text-sm">Brand
            <select className="field" value={brand} onChange={(e) => { setBrand(e.target.value); setModelId(""); }}>
              <option value="">Select</option>
              {brands.map((b) => <option key={b}>{b}</option>)}
            </select>
          </label>
          <label className="space-y-1 text-sm">Model
            <select className="field" value={modelId} onChange={(e) => setModelId(e.target.value)}>
              <option value="">Select</option>
              {models.filter((m) => m.brand === brand).map((m) => <option key={m.id} value={m.id}>{m.model}</option>)}
            </select>
          </label>
          <div className="space-y-1 text-sm">Color<ColorSelect value={color} onChange={setColor} options={PHONE_COLORS} /></div>
          <div className="space-y-1 text-sm">Storage<OptionSelect label="Storage" value={storage} onChange={setStorage} options={isComputer ? COMPUTER_DISK : PHONE_STORAGE} placeholder="Select storage" /></div>
          <label className="space-y-1 text-sm">Condition
            <select className="field" value={condition} onChange={(e) => setCondition(e.target.value)}>
              {[...new Set([...CONDITIONS, condition])].map((c) => <option key={c}>{c}</option>)}
            </select>
          </label>
          <label className="space-y-1 text-sm">Battery health
            <select className="field" value={battery} onChange={(e) => setBattery(e.target.value)}>
              <option value="">Not checked</option>
              {BATTERY_OPTIONS.map((n) => <option key={n} value={n}>{n}%</option>)}
            </select>
          </label>
          <label className={`${isOwner ? "" : "col-span-2 "}space-y-1 text-sm`}>Selling price (¥)
            <Input inputMode="numeric" value={price} onChange={(e) => setPrice(e.target.value.replace(/\D/g, ""))} />
          </label>
          {isOwner && (
            <label className="space-y-1 text-sm">Cost / purchase price (¥) <span className="text-xs text-muted-foreground">owner only</span>
              <Input inputMode="numeric" value={costValue} placeholder="Not set" onChange={(e) => setCostText(e.target.value.replace(/\D/g, ""))} />
            </label>
          )}
        </div>
        <p className="text-xs text-muted-foreground">The label code ({product.product_code}) stays the same, so the printed label still works. Reprint it if the details on it changed.</p>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <div className="flex flex-wrap justify-end gap-2">
          {isOwner && product.status !== "sold" && !deleting && <Button variant="ghost" className="mr-auto text-destructive" disabled={busy} onClick={() => setDeleting(true)}>Delete product…</Button>}
          <Button variant="outline" disabled={busy} onClick={onClose}>Cancel</Button>
          <Button disabled={busy || !modelId || !price || !imei} onClick={() => void save()}>{busy ? "Saving…" : "Save changes"}</Button>
        </div>
        {deleting && (
          <div className="space-y-2 rounded-lg border border-destructive/50 bg-destructive/5 p-3">
            <p className="text-sm font-semibold text-destructive">Delete {product.product_code}</p>
            <p className="text-xs">For a product added by mistake (double entry, test, wrong phone). Sold products can't be deleted. A full copy is kept in the Activity log.</p>
            <Input aria-label="Reason for deleting" placeholder="Reason, e.g. added twice (IMEI 2)" value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} />
            <div className="flex gap-2">
              <Button variant="destructive" disabled={busy || reason.trim().length < 3} onClick={() => void remove()}>{busy ? "Deleting…" : "Delete permanently"}</Button>
              <Button variant="ghost" disabled={busy} onClick={() => { setDeleting(false); setReason(""); }}>Keep it</Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
