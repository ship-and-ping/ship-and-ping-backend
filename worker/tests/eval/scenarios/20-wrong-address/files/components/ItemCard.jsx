"use client";
import { useState } from "react";
import { loadDetail } from "../lib/items-client.js";

export default function ItemCard({ item }) {
  const [detail, setDetail] = useState(null);
  const open = () => loadDetail(item).then(setDetail).catch(() => setDetail({ failed: true }));
  return (
    <button onClick={open}>
      {item.name}
      {detail && (detail.failed ? " 불러오지 못했어요" : ` ${detail.days}일 대여`)}
    </button>
  );
}
