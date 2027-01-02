export function render(plants) {
  const list = document.querySelector("#results");
  list.replaceChildren(...plants.map(plant => {
    const row = document.createElement("li");
    row.textContent = plant.name;
    return row;
  }));
}
