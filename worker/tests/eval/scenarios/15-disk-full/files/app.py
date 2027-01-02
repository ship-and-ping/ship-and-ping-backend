from httpkit import App, main
import entries
import exporter

app = App()


@app.route("GET", "/api/entries/:month")
def list_entries(request, month):
    return entries.month_entries(month, 50)


@app.route("POST", "/api/exports/:month")
def export_month(request, month):
    return exporter.export_month(month)


if __name__ == "__main__":
    main(app)
