import csv
import os
import tempfile

import entries

EXPORT_DIR = os.environ.get("EXPORT_DIR", tempfile.gettempdir())


def export_month(month):
    rows = entries.month_entries(month)
    file = tempfile.NamedTemporaryFile("w", dir=EXPORT_DIR, suffix=".csv", newline="", encoding="utf-8", delete=False)
    try:
        with file:
            writer = csv.writer(file)
            writer.writerow(["day", "memo", "amount"])
            for row in rows:
                writer.writerow([row["day"], row["memo"], row["amount"]])
        with open(file.name, encoding="utf-8") as saved:
            text = saved.read()
    finally:
        os.unlink(file.name)
    return {"month": month, "rows": len(rows), "csv": text}
