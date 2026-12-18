# -*- coding: utf-8 -*-
"""図1・図2を作る（出力/集計サマリー.csv から）。使い方：python3 -I figures.py"""
import csv
import os

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402
from matplotlib import font_manager  # noqa: E402

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(os.path.dirname(HERE), "出力")

for p in font_manager.findSystemFonts():
    if "NotoSansCJK" in p and ("Regular" in p or "-Regular" in p):
        font_manager.fontManager.addfont(p)
plt.rcParams["font.family"] = "Noto Sans CJK JP"
plt.rcParams["axes.unicode_minus"] = False

TEXT, TEXT2, GRID = "#191919", "#666666", "#e5e5e5"
SERIES = {"みずほ": "#257de0", "MUFG": "#f47230", "SMFG": "#00b894"}  # 既定パレットの1〜3番（検証済み・値は図に直接表示）
BANK_ORDER = ["みずほ", "MUFG", "SMFG"]
UNAVAILABLE = set()


def load():
    with open(os.path.join(OUT, "集計サマリー.csv"), encoding="utf-8-sig") as f:
        return {r["銀行"]: r for r in csv.DictReader(f) if r["資料"] == "統合報告書"}


def style(ax):
    for s in ("top", "right", "left"):
        ax.spines[s].set_visible(False)
    ax.spines["bottom"].set_color(GRID)
    ax.tick_params(axis="both", colors=TEXT2, length=0, labelsize=9)
    ax.xaxis.grid(True, color=GRID, linewidth=0.8)
    ax.set_axisbelow(True)


def fig1(data):
    metrics = [("DX被覆率(%)_除外後", "DX被覆率（DX文÷全文）%"),
               ("AI文の割合(AI文÷DX文×100)_除外後", "AI文の割合（AI文÷DX文）%"),
               ("AI文÷全文×100_除外後", "AI文÷全文 %")]
    fig, axes = plt.subplots(1, 3, figsize=(10, 3.4), sharey=True)
    ys = list(range(len(BANK_ORDER)))[::-1]
    for ax, (col, title) in zip(axes, metrics):
        vmax = max(float(data[b][col]) for b in data)
        for y, b in zip(ys, BANK_ORDER):
            if b in UNAVAILABLE or b not in data:
                ax.text(vmax * 0.02, y, "取得不可（403）", va="center", ha="left", fontsize=8.5, color=TEXT2)
                continue
            v = float(data[b][col])
            ax.barh(y, v, height=0.55, color=SERIES[b], edgecolor="white", linewidth=2)
            ax.text(v + vmax * 0.03, y, f"{v:.1f}", va="center", ha="left", fontsize=9.5, color=TEXT)
        ax.set_xlim(0, vmax * 1.3)
        ax.set_ylim(-0.6, len(BANK_ORDER) - 0.4)
        ax.set_title(title, fontsize=10, color=TEXT, loc="left", pad=10)
        style(ax)
    axes[0].set_yticks(ys)
    axes[0].set_yticklabels(BANK_ORDER, fontsize=10, color=TEXT)
    fig.suptitle("図1　統合報告書2026のDX被覆率とAI文の割合（ノイズ除外後）", x=0.01, ha="left",
                 fontsize=12, color=TEXT)
    n = "　".join(f"{b}：全文{data[b]['全文数_除外後']}・DX文{data[b]['DX文数_除外後']}・AI文{data[b]['AI文数_除外後']}"
                 for b in BANK_ORDER)
    fig.text(0.01, 0.01, f"文数　{n}", fontsize=8, color=TEXT2)
    fig.tight_layout(rect=(0, 0.05, 1, 0.93))
    fig.savefig(os.path.join(OUT, "図1_DX被覆率とAI文の割合.png"), dpi=200)
    plt.close(fig)


def fig2(data):
    themes = ["守り", "攻め", "基盤・リスク", "人材・組織", "該当なし"]
    labels = ["守り（効率化）", "攻め（顧客・新事業）", "基盤・リスク", "人材・組織", "どのテーマにも該当なし"]
    banks = BANK_ORDER
    fig, ax = plt.subplots(figsize=(8, 5.2))
    h = 0.27
    for i, b in enumerate(banks):
        nai = int(data[b]["AI文数_除外後"])
        for j, t in enumerate(themes):
            if t == "該当なし":
                v = 100 * int(data[b]["テーマ_該当なし_文数"]) / nai
                c = int(data[b]["テーマ_該当なし_文数"])
            else:
                v = float(data[b][f"テーマ_{t}_AI文に占める%"])
                c = int(data[b][f"テーマ_{t}_文数"])
            y = (len(themes) - 1 - j) + (1 - i) * (h + 0.02)
            ax.barh(y, v, height=h, color=SERIES[b], edgecolor="white", linewidth=2,
                    label=f"{b}（AI文 {nai}文）" if j == 0 else None)
            ax.text(v + 1, y, f"{v:.1f}%（{c}文）", va="center", ha="left", fontsize=8.5, color=TEXT)
    ax.set_yticks(range(len(themes)))
    ax.set_yticklabels(labels[::-1], fontsize=10, color=TEXT)
    ax.set_xlim(0, 60)
    ax.set_xlabel("AI文に占める割合（%）。1文が複数のテーマに入るので合計は100%にならない", fontsize=8.5, color=TEXT2)
    style(ax)
    ax.legend(loc="upper right", frameon=False, fontsize=9)
    ax.set_title("図2　AI文のテーマ構成（統合報告書2026・ノイズ除外後）", loc="left", fontsize=12, color=TEXT)
    fig.tight_layout()
    fig.savefig(os.path.join(OUT, "図2_AIテーマ構成.png"), dpi=200)
    plt.close(fig)


if __name__ == "__main__":
    d = load()
    fig1(d)
    fig2(d)
    print("ok")
