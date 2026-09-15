import { OrderHistory } from "@/components/OrderHistory";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const metadata = { title: "Your orders" };

export default function OrdersPage() {
  return <OrderHistory />;
}
