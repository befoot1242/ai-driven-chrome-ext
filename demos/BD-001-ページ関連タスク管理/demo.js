// @trace BD-001-ページ関連タスク管理
const now = new Date();
const year = String(now.getFullYear()).padStart(4, "0");
const month = String(now.getMonth() + 1).padStart(2, "0");
const day = String(now.getDate()).padStart(2, "0");
const currentDate = `${year}-${month}-${day}`;

document.querySelector("#today").textContent = `端末の現地日付: ${currentDate}`;

const dueDate = document.querySelector("#due-date");
dueDate.value = currentDate;
document.querySelector("#demo-due-date").textContent = currentDate;

document.querySelector("#due-none").addEventListener("click", () => {
  dueDate.value = "";
  document.querySelector("#demo-due-date").textContent = "なし";
});
