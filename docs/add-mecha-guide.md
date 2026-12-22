# 新增机甲与技能配置指南

`data/mechas.json` 和 `data/skills.json` 是前后端共用的唯一配置真源：
- **前端构建 / 离线单机**：`src/config/mechas.ts` 与 `src/config/skills.ts` 直接导入这两份 JSON。
- **Go 联机后端**：启动时读取 `data/*.json` 并通过 `/api/catalog` 下发，联机大厅收到目录后自动校验并热更新前端内存注册表。

---

## 新增一台机甲与 5 个技能的标准步骤

1. **在 `data/skills.json` 新增 5 个技能**（每台机甲固定 5 槽位：`1 BASIC_COMBO + 1 DEFENSE + 2 OFFENSE + 1 ULTIMATE`）。
2. **在 `data/mechas.json` 新增机甲条目**，并将新机 ID 追加到顶层 `order` 数组。
3. **（可选，联机抽卡）在 `data/gacha_pools.json` 的卡池 `entries` 中加入新机甲**。
4. **校验并刷新 `catalogHash`**：
   ```bash
   npm run validate-catalog
   ```
5. **重新打包前端（如需离线/内置最新配置）并重启 `owland-server`**。

---

## 可选预设枚举速查

| 字段 | 可选预设值 |
|---|---|
| `assembly.headStyle` | `aero_helmet` \| `horned_samurai` \| `flat_siege` \| `sharp_ninja` |
| `assembly.shoulderStyle` | `sleek_pauldrons` \| `layered_blade` \| `heavy_bulk` \| `wing_fin` |
| `assembly.chestStyle` | `streamlined` \| `angular_core` \| `fortress_plate` \| `slim_vector` |
| `assembly.spineStyle` | `titanium_violet` \| `gold_crest` \| `dual_exhaust` \| `thruster_fins` |
| `assembly.forearmStyle` | `gauntlet` \| `bracer_blade` \| `pile_bunker` \| `twin_edge` |
| `emblemStyle` | `seraph_wings` \| `crescent_blade` \| `hex_reactor` \| `twin_rift` \| `hex_core` |
| `ultChargePoseId` | `ult_charge` \| `valk_ult_charge` \| `ronin_ult_charge` \| `titan_ult_charge` \| `phantom_ult_charge` |
| `ultChargeBackdropStyle` | `seraph_halo` \| `solar_eclipse` \| `magma_spires` \| `phantom_echoes` \| `generic_halo` |
| `cameraProfile.ultDirectorPreset` | `striker_wings` \| `samurai_eclipse` \| `siege_bunker` \| `mirage_blitz` |

---

## 新增机甲关键配置字段片段（`data/mechas.json`）

```json
{
  "id": "emerald_sentinel",
  "slotIndex": 5,
  "displayName": "翡翠哨兵",
  "shortName": "哨兵",
  "codename": "EMERALD SENTINEL",
  "roleSummary": "高机动强袭 · 翠星突袭",
  "archetype": "striker",
  "emblemStyle": "hex_core",
  "voiceProfile": {
    "label": "翡翠哨兵",
    "color": "#34d399",
    "commsHz": 270,
    "voiceKey": "emerald_sentinel"
  },
  "cameraProfile": {
    "victoryTorsoRatio": 0.52,
    "autoPortrait": {
      "focusYOffset": 2.25,
      "yawOffsetDeg": 24,
      "distance": 10.6
    },
    "ultDirectorPreset": "striker_wings"
  },
  "ultChargePoseId": "valk_ult_charge",
  "ultChargeBackdropStyle": "seraph_halo",
  "loadout": {
    "basicCombo": "em_combo",
    "defense": "em_defense",
    "offense": ["em_offense_spin", "em_offense_slam"],
    "ultimate": "em_ult"
  },
  "skillIds": ["em_combo", "em_defense", "em_offense_spin", "em_offense_slam", "em_ult"]
}
```

> 完整字段可直接复制 `data/mechas.json` 中任意现有机体条目（如 `valkyrie`）并修改上述字段、配色 `palette`、`themeCss`、`stats` 与 `aiProfile`。

## 大招行为开关（`data/skills.json` → `ultimateSpec`）

```json
"ultimateSpec": {
  "moveName": "翠星零破",
  "moveSubName": "EMERALD ZERO BREAK",
  "cnTitle": "翠星零破界域斩",
  "telegraphSec": 0.4,
  "freezeSec": 1.65,
  "activeSec": 1.38,
  "rushSpeed": 48,
  "guardDamageReduction": 0.3,
  "impactAccentHex": 1096065,
  "impactAngleRad": -0.45,
  "legacyImpactStyle": "custom_accent",
  "blitzOrbitFlashes": 3,
  "spawnSlashRift": true
}
```

- `blitzOrbitFlashes`：`0` 为直线突进残影，`1..8` 为环绕目标多段瞬闪残影与切线。
- `spawnSlashRift`：`true` 命中时触发空间斜斩裂隙；地裂砸击类大招可设 `false`。
