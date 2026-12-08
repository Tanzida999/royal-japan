import { LINE_URL, partLabel, payLabel } from "@/lib/pos";
import { yen } from "@/lib/app";
import { QRCodeSVG } from "qrcode.react";
import { ShopLogo } from "./ShopLogo";

export type ReceiptData = {
  shop: string;
  receipt_no: string;
  date: string;
  item: string;
  imei: string;
  price: number;
  payment: string;
  customer: string;
  staff: string;
  customer_phone?: string;
  address?: string;
  postal_code?: string;
  phone?: string;
  logo?: string | null;
  footer?: string;
  items?: { model: string; storage: string; ram?: string; color: string; condition?: string; imei: string; price: number; quantity?: number | undefined; unit_price?: number; discount?: number }[];
  note?: string | undefined;
  subtotal?: number;
  discount?: number;
  paid?: number;
  change?: number;
  tax?: number | undefined;
  payments?: { method: string; amount: number; card?: string }[];
  delivery?: string | undefined;
  addressee?: string | undefined;
  purpose?: string | undefined;
  /** Google review link of the shop: printed as a QR code */
  review_url?: string | null;
};

export function Receipt({ receipt, format = "thermal" }: { receipt: ReceiptData; format?: "thermal" | "a4" }) {
  return (
    <div className={`print-area receipt-print ${format === "a4" ? "receipt-a4 max-w-3xl" : "max-w-xs"} mx-auto space-y-2 rounded-xl border bg-card p-4 font-mono text-sm`}>
      <ShopLogo path={receipt.logo ?? null} name={receipt.shop} />
      <div className="text-center text-base font-bold">{receipt.shop}</div>
      {receipt.address && <div className="text-center text-xs">{receipt.postal_code} {receipt.address}</div>}
      {receipt.phone && <div className="text-center text-xs">Tel: {receipt.phone}</div>}
      <div className="text-center text-xs">Receipt {receipt.receipt_no}</div>
      {receipt.addressee && <div className="space-y-2 border-y py-2"><div className="text-center text-lg font-bold">Receipt</div><div>{receipt.addressee}</div><div>Purpose: {receipt.purpose || "For goods"}</div></div>}
      <div className="text-xs">{receipt.date}</div>
      <hr />
      {receipt.items ? receipt.items.map((i,index) => <div key={`${i.imei}-${index}`} className="space-y-1 border-b pb-2"><div>{i.model} {i.storage}{i.ram ? ` RAM ${i.ram}` : ""} {i.color}</div>{i.imei && <div className="text-xs">IMEI: {i.imei}</div>}{i.quantity && <div className="text-xs">{i.quantity} × {yen(i.unit_price ?? i.price)}</div>}{(i.discount ?? 0) > 0 && <div className="flex justify-between text-xs"><span>Discount</span><span>−{yen(i.discount ?? 0)}</span></div>}<div className="text-right">{yen(i.price)}</div></div>) : <><div>{receipt.item}</div><div className="text-xs">IMEI: {receipt.imei}</div></>}
      <hr />
      <div className="flex justify-between"><span>Subtotal</span><span>{yen(receipt.subtotal ?? receipt.price)}</span></div>
      {(receipt.discount ?? 0) > 0 && <div className="flex justify-between"><span>Discount</span><span>−{yen(receipt.discount ?? 0)}</span></div>}
      <div className="flex justify-between font-bold">
        <span>TOTAL</span>
        <span>{yen(receipt.price)}</span>
      </div>
      <div className="flex justify-between"><span>Paid</span><span>{yen(receipt.paid ?? receipt.price)}</span></div>
      <div className="flex justify-between"><span>Change</span><span>{yen(receipt.change ?? 0)}</span></div>
      {receipt.tax !== undefined && <div className="flex justify-between text-xs"><span>Incl. consumption tax (10%)</span><span>{yen(receipt.tax)}</span></div>}
      {receipt.payments?.map(p => <div key={p.method} className="flex justify-between text-xs"><span>{partLabel(p)}</span><span>{yen(p.amount)}</span></div>)}
      <div className="flex justify-between text-xs">
        <span>Payment</span>
        <span>{payLabel(receipt.payment)}</span>
      </div>
      {receipt.delivery && <div className="text-xs">{receipt.delivery}</div>}
      {receipt.customer && <div className="text-xs">Customer: {receipt.customer}</div>}
      {receipt.customer_phone && <div className="text-xs">Customer phone: {receipt.customer_phone}</div>}
      <div className="text-xs">Staff: {receipt.staff}</div>
      {receipt.note && <div className="space-y-1 border-t pt-2"><div className="text-xs font-bold">Notes</div><div className="whitespace-pre-wrap break-words text-xs">{receipt.note}</div></div>}
      <div className="whitespace-pre-wrap pt-2 text-center text-xs">{receipt.footer || "Thank you!"}</div>
      <div className={`grid border-t pt-2 text-center text-xs ${receipt.review_url ? "grid-cols-2 gap-2" : "grid-cols-1"}`}>
        <div className="flex flex-col items-center gap-1">
          <div className="font-bold">LINE友だち追加</div>
          <div className="text-[10px] leading-tight">LINEで無料査定・お得な情報<br />Add us on LINE</div>
          <QRCodeSVG value={LINE_URL} size={96} level="M" marginSize={1} />
          <div className="text-[10px]">ID: @844awkvy</div>
        </div>
        {receipt.review_url && (
          <div className="flex flex-col items-center gap-1">
            <div className="font-bold">Google口コミ ★★★★★</div>
            <div className="text-[10px] leading-tight">口コミをお願いします<br />Please leave a review</div>
            <QRCodeSVG value={receipt.review_url} size={96} level="M" marginSize={1} />
          </div>
        )}
      </div>
      <div className="text-center text-[10px]">スマホのカメラで読み取ってください</div>
    </div>
  );
}
