import { SellForm } from "@/components/SellForm";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const metadata = { title: "Sell" };

export default function SellPage() {
  return <SellForm />;
}
