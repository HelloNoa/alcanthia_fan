import { growthEditor } from "./combat_growth.js";
import { partyOrderControls } from "./party_order.js";
import { api, gamedata } from "./api.js";
import { duelWinRate, raidWinRate, simulateRaid } from "./battle.js";
import { escapeHtml, hydrateCombatIcons, renderCombatFlow } from "./combat_log.js";
import {
  combineRaidRates,
  describeRaidAvailability,
  normalizeRaidProfile,
  raidAttackerOpeningChance,
  stealthOpeningChance,
  wardingStoneMultiplier,
} from "./raid_profile.js";
import { createSearchPicker } from "./search_picker.js";
import { adventurerIcon, itemIcon } from "./sprites.js";

const RAID_STORE = "alc_raid_sim_v1";
const RAID_TRIALS = 1000;
const RAID_SEED = 20260723;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const clamp = (value, min, max) => Math.max(
  min,
  Math.min(max, Number.isFinite(Number(value)) ? Number(value) : min),
);
const percent = (value, digits = 1) => `${(value * 100).toFixed(digits)}%`;
const averageTurn = (value) => value == null ? "-" : `${value.toFixed(1)}턴`;

function normalizeEditableParty(rawParty) {
  const raw = rawParty && typeof rawParty === "object" ? rawParty : {};
  return {
    adventurers: (Array.isArray(raw.adventurers) ? raw.adventurers : [])
      .filter((member) => member && member.id)
      .slice(0, 4)
      .map((member) => ({
        id: String(member.id),
        level: Math.floor(clamp(member.level ?? 1, 1, 100)),
        refinements: Array.isArray(member.refinements)?member.refinements.map(r=>({...r})):[],
        equip: member.equip ? String(member.equip) : undefined,
        equipEnh: clamp(member.equipEnh, 0, 99),
        engraved: (Array.isArray(member.engraved) ? member.engraved : []).map((gem) => (
          gem && (gem.itemCode || gem.code)
            ? {
              itemCode: String(gem.itemCode || gem.code),
              enhancement: clamp(gem.enhancement ?? gem.enh, 0, 20),
            }
            : null
        )),
      })),
    potions: (Array.isArray(raw.potions) ? raw.potions : [])
      .filter((potion) => potion && (potion.code || potion.itemCode))
      .slice(0, 4)
      .map((potion) => ({
        code: String(potion.code || potion.itemCode),
        enh: clamp(potion.enh ?? potion.enhancement, 0, 40),
      })),
  };
}

function readStoredSettings(key = RAID_STORE) {
  try {
    const value = JSON.parse(localStorage.getItem(key) || "null");
    return value && typeof value === "object" ? value : {};
  } catch {
    return {};
  }
}

function writeStoredSettings(settings, key = RAID_STORE) {
  try { localStorage.setItem(key, JSON.stringify(settings)); } catch {}
}

function userQuery(query) {
  const value = String(query || "").trim();
  return UUID_PATTERN.test(value) ? { userId: value } : { nickname: value };
}

function roleName(type) {
  return ({
    dealer: "딜러",
    tank: "탱커",
    healer: "힐러",
    support: "지원",
    nuker: "누커",
  })[type] || type || "";
}

function makeProfileErrorMarkup(errors) {
  if (!errors?.length) return "";
  return `<div class="raid-data-errors">
    <b>정확도 확인 필요</b>
    ${errors.map((error) => `<span>${escapeHtml(error)}</span>`).join("")}
    <small>불러온 원본 정보의 확인 사항입니다. 편성을 수정한 경우 수정된 정보를 기준으로 검사합니다.</small>
  </div>`;
}

export async function raidSim(body, selectedMode) {
  const mode = (selectedMode || readStoredSettings("alc_pvp_mode").mode) === "duel" ? "duel" : "raid";
  const isDuel = mode === "duel";
  const storeKey = isDuel ? "alc_duel_sim_v1" : RAID_STORE;
  const battleLabel = isDuel ? "결투" : "습격";
  let disposed = false;
  const gameData = await gamedata();
  const adventurerEntries = Object.entries(gameData.adventurers || {})
    .sort(([, left], [, right]) => (left.grade || 0) - (right.grade || 0)
      || left.name.localeCompare(right.name));
  const equipmentCodes = Object.keys(gameData.equipment_stats || {})
    .sort((left, right) => (gameData.items?.[left]?.name || left)
      .localeCompare(gameData.items?.[right]?.name || right));
  const gemCodes = Object.keys(gameData.gem_effects || {})
    .sort((left, right) => (gameData.items?.[left]?.name || left)
      .localeCompare(gameData.items?.[right]?.name || right));
  const potionCodes = Object.keys(gameData.potion_combat || {})
    .sort((left, right) => (gameData.items?.[left]?.name || left)
      .localeCompare(gameData.items?.[right]?.name || right));
  const itemName = (code) => gameData.items?.[code]?.name || code;

  const adventurerChoices = adventurerEntries.map(([code, adventurer]) => ({
    code,
    label: `${adventurer.name} · ${adventurer.title || roleName(adventurer.type)}`,
    detail: `${roleName(adventurer.type)} · ★${adventurer.grade || 0}`,
    keywords: `${adventurer.name} ${adventurer.title || ""} ${adventurer.type || ""}`,
    iconKey: adventurer.spriteKey,
  }));
  const equipmentChoices = [
    { code: "", label: "장비 없음" },
    ...equipmentCodes.map((code) => ({
      code,
      label: itemName(code),
      detail: ["atk", "def", "hp", "mp"]
        .filter((stat) => gameData.equipment_stats[code]?.[stat])
        .map((stat) => `${stat.toUpperCase()} ${gameData.equipment_stats[code][stat]}`)
        .join(" · "),
    })),
  ];
  const gemChoices = [
    { code: "", label: "빈 소켓" },
    ...gemCodes.map((code) => ({ code, label: itemName(code) })),
  ];
  const potionChoices = potionCodes.map((code) => ({ code, label: itemName(code) }));

  const stored = readStoredSettings(storeKey);
  let attackerProfile = null;
  let defenderProfile = null;
  let attackerParty = { adventurers: [], potions: [] };
  let defenderParty = { adventurers: [], potions: [] };
  let wardingOverride = null; // null uses the imported garden; -1 means no active stone.
  let stealthEnhancement = stored.stealthEnhancement == null
    ? null
    : clamp(stored.stealthEnhancement, 0, 40);
  let lastResult = null;
  const imports = { attacker: { request: 0 }, defender: { request: 0 } };

  body.innerHTML = `
    <div class="raid-sim">
      <div class="raid-title-row">
        <div>
          <h3>🛡️ 실제 유저 PvP 시뮬레이터</h3>
          <p class="muted">양측 공개 파티를 불러와 편성과 강화도를 바꿔 테스트하세요. 변경은 시뮬레이터에만 적용됩니다.</p>
        </div>
        <span class="raid-readonly">가상 전투</span>
      </div>

      <label class="raid-mode">전투 종류
        <select id="raid-mode"><option value="raid" ${!isDuel ? "selected" : ""}>텃밭 습격</option><option value="duel" ${isDuel ? "selected" : ""}>술집 결투</option></select>
      </label>
      <p class="muted">${isDuel ? "결투 방어 편성을 불러옵니다. 같은 조건에서 선공을 바꿔 2회 전투하며, 모두 이기면 승리·모두 지면 패배·그 외에는 무승부입니다. 은신과 경계석은 적용하지 않습니다." : "텃밭 방어 편성을 불러옵니다. 은신·경계석에 따른 선공 확률로 승률을 계산합니다."}</p>
      <div class="raid-user-grid">
        <section class="raid-user-panel defender">
          <div class="raid-panel-head">
            <div><span class="raid-side-label">방어</span><b>방어 유저 불러오기</b></div>
            <span class="muted">불러온 뒤 편집 가능</span>
          </div>
          <form class="raid-user-search" id="raid-defender-form">
            <input id="raid-defender-query" type="search" autocomplete="off" placeholder="닉네임 또는 유저 ID" aria-label="방어 유저 검색">
            <button type="submit">불러오기</button>
          </form>
          <div id="raid-defender-profile" class="raid-profile-state">방어 유저를 불러오세요.</div>
          <div id="raid-defender-party"></div>
        </section>

        <section class="raid-user-panel attacker">
          <div class="raid-panel-head">
            <div><span class="raid-side-label">공격</span><b>공격 유저 불러오기</b></div>
            <span class="muted">불러온 뒤 편집 가능</span>
          </div>
          <form class="raid-user-search" id="raid-attacker-form">
            <input id="raid-attacker-query" type="search" autocomplete="off" placeholder="닉네임 또는 유저 ID" aria-label="공격 유저 검색">
            <button type="submit">불러오기</button>
          </form>
          <div id="raid-attacker-profile" class="raid-profile-state">공격 유저를 불러오세요.</div>
          <div id="raid-attacker-party"></div>
        </section>
      </div>

      <section class="raid-rules">
        <div class="raid-opening-settings" ${isDuel ? 'style="display:none"' : ""}>
          <div class="raid-opening-row">
            <span id="raid-stealth-icon" class="raid-rule-icon"></span>
            <label for="raid-stealth"><b>공격 은신포션</b></label>
            <select id="raid-stealth">
              <option value="">미사용</option>
              ${Array.from({ length: 41 }, (_, enhancement) => (
                `<option value="${enhancement}">+${enhancement}</option>`
              )).join("")}
            </select>
            <span id="raid-stealth-rate" class="raid-opening-rate"></span>
          </div>
          <div class="raid-opening-row">
            <span id="raid-warding-icon" class="raid-rule-icon"></span>
            <label for="raid-warding-mode"><b>방어 경계석</b></label>
            <select id="raid-warding-mode">
              <option value="profile">불러온 정보</option>
              <option value="none">없음</option>
              <option value="custom">강화도 지정</option>
            </select>
            <label id="raid-warding-custom" class="adv-enh" hidden>+<input id="raid-warding-enh" class="adv-enh-in" type="number" min="0" max="999" value="0" aria-label="방어 경계석 강화도"></label>
            <span id="raid-warding-rate" class="raid-opening-rate">방어 프로필에서 자동 확인</span>
          </div>
        </div>
        <div class="raid-rule-summary">
          <span>양측 1명씩 교대 행동</span>
          <span>최대 200행동</span>
          <span>수정구 점술 5레벨 · 25% 부활</span>
          <span>포션 자동 사용</span>
        </div>
      </section>

      <button id="raid-run" class="adv-run raid-run" type="button">🛡️ ${battleLabel} 승률 계산 (선공별 ${RAID_TRIALS.toLocaleString("ko-KR")}회)</button>
      <div id="raid-result"></div>
      <div class="calc-note raid-note" ${isDuel ? 'style="display:none"' : ""}>실제 습격 가능 여부는 안내 정보로만 표시합니다. 보호 상태이거나 오늘 이미 습격한 대상이어도 가상 전투는 실행할 수 있습니다. 전리품과 1시간 생산량은 계산하지 않습니다.</div>
    </div>`;

  const query = (selector) => body.querySelector(selector);
  const resultElement = query("#raid-result");
  const attackerInput = query("#raid-attacker-query");
  const defenderInput = query("#raid-defender-query");
  const stealthSelect = query("#raid-stealth");
  stealthSelect.value = stealthEnhancement == null ? "" : String(stealthEnhancement);
  itemIcon(query("#raid-stealth-icon"), "stealth_potion", "ic");
  itemIcon(query("#raid-warding-icon"), "warding_stone", "ic");

  const settingsSnapshot = () => ({
    attackerUserId: attackerProfile?.userId || stored.attackerUserId || "",
    defenderUserId: defenderProfile?.userId || stored.defenderUserId || "",
    attackerParty: attackerProfile ? attackerParty : stored.attackerParty,
    defenderParty: defenderProfile ? defenderParty : stored.defenderParty,
    wardingOverride: defenderProfile ? wardingOverride : stored.wardingOverride,
    stealthEnhancement,
  });
  const saveSettings = () => writeStoredSettings(settingsSnapshot(), storeKey);
  const markChanged = () => {
    lastResult = null;
    resultElement.innerHTML = `<div class="raid-result-empty">편성이 변경되었습니다. 승률을 다시 계산하세요.</div>`;
    saveSettings();
  };
  const effectiveWarding = () => wardingOverride == null
    ? defenderProfile?.wardingStones
    : { known: true, enhancements: wardingOverride < 0 ? [] : [wardingOverride] };
  const updateOpeningRate = () => {
    query("#raid-warding-mode").disabled = !defenderProfile;
    query("#raid-warding-mode").value = wardingOverride == null ? "profile" : wardingOverride < 0 ? "none" : "custom";
    query("#raid-warding-custom").hidden = wardingOverride == null || wardingOverride < 0;
    query("#raid-warding-enh").value = Math.max(0, wardingOverride || 0);
    const baseChance = stealthOpeningChance(stealthEnhancement);
    const warding = effectiveWarding();
    const levels = warding?.enhancements || [];
    const multiplier = wardingStoneMultiplier(levels);
    const finalChance = raidAttackerOpeningChance(stealthEnhancement, levels);

    query("#raid-stealth-rate").textContent = stealthEnhancement == null
      ? "은신 미사용 · 방어 선공"
      : levels.length
        ? `기본 ${percent(baseChance)} → 최종 ${percent(finalChance)}`
        : `공격 선공 ${percent(baseChance)} · 실패 시 방어 선공`;

    const wardingRate = query("#raid-warding-rate");
    if (!defenderProfile) {
      wardingRate.textContent = "방어 프로필에서 자동 확인";
    } else if (!warding?.known) {
      wardingRate.textContent = "텃밭 정보가 없어 확인 불가";
    } else if (!levels.length) {
      wardingRate.textContent = "효과가 켜진 경계석 없음";
    } else {
      const highest = Math.max(...levels);
      const ignored = levels.length - 1;
      wardingRate.textContent = `최고 +${highest} 적용`
        + `${ignored ? ` · 나머지 ${ignored}개 제외` : ""}`
        + ` · 은신 선공 ×${percent(multiplier)}`;
    }
  };

  const renderProfileState = (side, normalized, loadingMessage = "") => {
    const element = query(`#raid-${side}-profile`);
    if (imports[side].error) {
      element.className = "raid-profile-state error";
      element.textContent = imports[side].error;
      return;
    }
    if (imports[side].pending) loadingMessage = "공개 프로필을 불러오는 중...";
    if (loadingMessage) {
      element.className = "raid-profile-state loading";
      element.textContent = loadingMessage;
      return;
    }
    if (!normalized) {
      element.className = "raid-profile-state";
      element.textContent = `${side === "attacker" ? "공격" : "방어"} 유저를 불러오세요.`;
      return;
    }
    const availability = describeRaidAvailability(normalized.raidAvailability);
    const party = side === "attacker" ? attackerParty : defenderParty;
    element.className = `raid-profile-state loaded${!isDuel && side === "defender" && availability.canRaid === false ? " blocked" : ""}`;
    element.innerHTML = `
      <div class="raid-profile-name">
        <b>${escapeHtml(normalized.nickname || "이름 없음")}</b>
        <span>모험가 ${party.adventurers.length} · 포션 ${party.potions.length}</span>
      </div>
      ${!isDuel && side === "defender" ? `<div class="raid-availability ${availability.canRaid === true ? "open" : availability.canRaid === false ? "closed" : ""}">
        ${escapeHtml(availability.label)}
      </div>` : `<div class="raid-import-note">${isDuel ? "공개 결투 방어 편성" : "공개 텃밭 방어 편성"}을 ${side === "attacker" ? "공격 편성의 시작값으로" : "방어 편성으로"} 불러왔습니다.</div>`}
      ${makeProfileErrorMarkup(normalized.errors)}`;
  };

  const editableErrors = () => {
    const errors = [];
    for (const side of ["attacker", "defender"]) {
      const label = side === "attacker" ? "공격" : "방어";
      if (imports[side].pending) errors.push(`${label} 프로필을 불러오는 중입니다. 완료 후 다시 계산하세요.`);
      if (imports[side].error) errors.push(`${label} ${imports[side].error}`);
    }
    if (!attackerProfile) errors.push("공격 유저를 불러와야 합니다.");
    if (!defenderProfile) errors.push("방어 유저를 불러와야 합니다.");
    for (const [profile, party] of [[attackerProfile, attackerParty], [defenderProfile, defenderParty]]) {
      if (profile?.errors?.length && JSON.stringify(party) === JSON.stringify(normalizeEditableParty(profile.party))) {
        errors.push(...profile.errors);
      }
    }
    if (!isDuel && stealthEnhancement != null && defenderProfile && !effectiveWarding()?.known) {
      errors.push("방어 텃밭 정보가 없어 경계석 효과를 확인할 수 없습니다.");
    }
    if (!attackerParty.adventurers.length) errors.push("공격 모험가를 1명 이상 편성해야 합니다.");
    if (!isDuel && !attackerParty.potions.length) errors.push("실제 습격 규칙상 공격 포션이 최소 1개 필요합니다.");
    for (const [label, profile, party] of [
      ["공격", attackerProfile, attackerParty], ["방어", defenderProfile, defenderParty],
    ]) {
      if (profile && party.adventurers.length > profile.caps.adventurers) {
        errors.push(`${label} 유저의 파티 한도는 ${profile.caps.adventurers}명입니다.`);
      }
      if (profile && party.potions.length > profile.caps.potions) {
        errors.push(`${label} 유저의 포션 한도는 ${profile.caps.potions}개입니다.`);
      }
      const seen = new Set();
      party.adventurers.forEach((member) => {
        if (!gameData.adventurers?.[member.id]) errors.push(`알 수 없는 ${label} 모험가: ${member.id}`);
        if (seen.has(member.id)) errors.push(`같은 모험가는 한 번만 편성할 수 있습니다: ${gameData.adventurers?.[member.id]?.name || member.id}`);
        seen.add(member.id);
        if (member.equip && !gameData.equipment_stats?.[member.equip]) errors.push(`알 수 없는 ${label} 장비: ${member.equip}`);
        (member.engraved || []).filter(Boolean).forEach((gem) => {
          if (!gameData.gem_effects?.[gem.itemCode]) errors.push(`알 수 없는 ${label} 세공: ${gem.itemCode}`);
        });
      });
      party.potions.forEach((potion) => {
        if (!gameData.potion_combat?.[potion.code]) errors.push(`알 수 없는 ${label} 포션: ${potion.code}`);
      });
    }
    return [...new Set(errors)];
  };

  const renderEditableParty = (side) => {
    const isAttacker = side === "attacker";
    const label = isAttacker ? "공격" : "방어";
    const profile = isAttacker ? attackerProfile : defenderProfile;
    const party = isAttacker ? attackerParty : defenderParty;
    const element = query(`#raid-${side}-party`);
    element.replaceChildren();
    if (!profile) return;
    renderProfileState(side, profile);

    const resetButton = document.createElement("button");
    resetButton.type = "button";
    resetButton.className = "adv-add";
    resetButton.textContent = "불러온 편성으로 되돌리기";
    resetButton.onclick = () => {
      if (isAttacker) attackerParty = normalizeEditableParty(profile.party);
      else {
        defenderParty = normalizeEditableParty(profile.party);
        wardingOverride = null;
        updateOpeningRate();
      }
      markChanged();
      renderEditableParty(side);
    };
    element.appendChild(resetButton);

    const partyHeader = document.createElement("div");
    partyHeader.className = "raid-edit-section-head";
    partyHeader.innerHTML = `<div><b>${label} 모험가</b><span>${party.adventurers.length}/${profile.caps.adventurers}</span></div>`;
    const addMemberButton = document.createElement("button");
    addMemberButton.type = "button";
    addMemberButton.className = "adv-add";
    addMemberButton.textContent = "+ 모험가";
    addMemberButton.disabled = party.adventurers.length >= profile.caps.adventurers;
    addMemberButton.onclick = () => {
      const next = adventurerEntries.find(([id]) => !party.adventurers.some((member) => member.id === id));
      if (!next) return;
      party.adventurers.push({ id: next[0], level:1, refinements:[], equip: undefined, equipEnh: 0, engraved: [] });
      markChanged();
      renderEditableParty(side);
    };
    partyHeader.appendChild(addMemberButton);
    element.appendChild(partyHeader);

    if (!isAttacker && !party.adventurers.length) {
      const empty = document.createElement("div");
      empty.className = "raid-empty-party";
      empty.innerHTML = "<b>방어 파티 없음</b><span>공격 측이 전투 없이 승리합니다. 모험가를 추가해 방어 편성을 구성할 수 있습니다.</span>";
      element.appendChild(empty);
    }

    const memberList = document.createElement("div");
    memberList.className = "raid-edit-members";
    party.adventurers.forEach((member, memberIndex) => {
      member.engraved ||= [];
      const card = document.createElement("article");
      card.className = "raid-edit-member";
      card.append(partyOrderControls(party.adventurers, memberIndex, target => {
        markChanged();
        renderEditableParty(side);
        element.querySelectorAll(".party-order-controls")[target]?.querySelector("button:not(:disabled)")?.focus();
      }));
      const main = document.createElement("div");
      main.className = "raid-edit-main";
      main.innerHTML = `
        <span data-picker="adventurer"></span>
        <span data-picker="equipment"></span>
        <label class="adv-enh">+<input type="number" min="0" max="99" value="${member.equipEnh || 0}" aria-label="장비 강화도"></label>
        <button type="button" class="adv-x" aria-label="모험가 제외" title="모험가 제외">✕</button>`;
      card.appendChild(main);
      card.append(growthEditor(member,gameData,markChanged));
      main.querySelector('[data-picker="adventurer"]').replaceWith(createSearchPicker({
        value: member.id,
        choices: adventurerChoices,
        placeholder: "모험가 검색",
        ariaLabel: `${label} 모험가 ${memberIndex + 1} 검색`,
        className: "adv-adventurer-picker",
        iconRenderer: (holder, choice, imageClass) => adventurerIcon(holder, choice.iconKey, imageClass),
        onSelect: (code) => {
          party.adventurers[memberIndex].id = code;
          markChanged();
          renderEditableParty(side);
        },
      }));
      main.querySelector('[data-picker="equipment"]').replaceWith(createSearchPicker({
        value: member.equip || "",
        choices: equipmentChoices,
        placeholder: "장비 검색",
        ariaLabel: `${gameData.adventurers?.[member.id]?.name || "모험가"} 장비 검색`,
        className: "adv-equip-picker",
        iconRenderer: (holder, choice, imageClass) => itemIcon(holder, choice.code, imageClass),
        onSelect: (code) => {
          party.adventurers[memberIndex].equip = code || undefined;
          if (!code) { party.adventurers[memberIndex].engraved = []; party.adventurers[memberIndex].refinements=[]; }
          markChanged();
          renderEditableParty(side);
        },
      }));
      main.querySelector('input[type="number"]').oninput = (event) => {
        member.equipEnh = clamp(event.target.value, 0, 99);
        event.target.value = member.equipEnh;
        markChanged();
      };
      main.querySelector(".adv-x").onclick = () => {
        party.adventurers.splice(memberIndex, 1);
        markChanged();
        renderEditableParty(side);
      };

      const sockets = document.createElement("div");
      sockets.className = "adv-sockets raid-sockets";
      member.engraved.forEach((slot, socketIndex) => {
        const row = document.createElement("div");
        row.className = "adv-socket-row";
        row.innerHTML = `
          <span class="adv-socket-label">소켓 ${socketIndex + 1}</span>
          <span data-picker="gem"></span>
          <label class="adv-enh">+<input type="number" min="0" max="20" value="${slot?.enhancement || 0}" aria-label="세공 강화도"${slot ? "" : " disabled"}></label>
          <button type="button" class="adv-x adv-socket-x" aria-label="소켓 삭제" title="소켓 삭제">✕</button>`;
        sockets.appendChild(row);
        row.querySelector('[data-picker="gem"]').replaceWith(createSearchPicker({
          value: slot?.itemCode || "",
          choices: gemChoices,
          placeholder: "세공 검색",
          ariaLabel: `소켓 ${socketIndex + 1} 세공 검색`,
          className: "adv-gem-picker",
          iconRenderer: (holder, choice, imageClass) => itemIcon(holder, choice.code, imageClass),
          onSelect: (code) => {
            const previous = member.engraved[socketIndex]?.enhancement || 0;
            member.engraved[socketIndex] = code ? { itemCode: code, enhancement: previous } : null;
            markChanged();
            renderEditableParty(side);
          },
        }));
        row.querySelector('input[type="number"]').oninput = (event) => {
          if (!member.engraved[socketIndex]) return;
          member.engraved[socketIndex].enhancement = clamp(event.target.value, 0, 20);
          event.target.value = member.engraved[socketIndex].enhancement;
          markChanged();
        };
        row.querySelector(".adv-socket-x").onclick = () => {
          member.engraved.splice(socketIndex, 1);
          markChanged();
          renderEditableParty(side);
        };
      });
      const addSocketButton = document.createElement("button");
      addSocketButton.type = "button";
      addSocketButton.className = "adv-add adv-add-socket";
      addSocketButton.textContent = "+ 소켓";
      addSocketButton.disabled = !member.equip;
      addSocketButton.title = member.equip ? "세공 소켓 추가" : "장비를 먼저 선택하세요";
      addSocketButton.onclick = () => {
        if (!member.equip) return;
        member.engraved.push(null);
        markChanged();
        renderEditableParty(side);
      };
      sockets.appendChild(addSocketButton);
      card.appendChild(sockets);
      memberList.appendChild(card);
    });
    element.appendChild(memberList);

    const potionHeader = document.createElement("div");
    potionHeader.className = "raid-edit-section-head potion";
    potionHeader.innerHTML = `<div><b>${label} 포션</b><span>${party.potions.length}/${profile.caps.potions}${isAttacker && !isDuel ? " · 최소 1개" : ""}</span></div>`;
    const addPotionButton = document.createElement("button");
    addPotionButton.type = "button";
    addPotionButton.className = "adv-add";
    addPotionButton.textContent = "+ 포션";
    addPotionButton.disabled = party.potions.length >= profile.caps.potions;
    addPotionButton.onclick = () => {
      if (!potionCodes.length) return;
      party.potions.push({ code: potionCodes[0], enh: 0 });
      markChanged();
      renderEditableParty(side);
    };
    potionHeader.appendChild(addPotionButton);
    element.appendChild(potionHeader);

    const potionList = document.createElement("div");
    potionList.className = "raid-edit-potions";
    if (isAttacker && !isDuel && !party.potions.length) {
      potionList.innerHTML = `<div class="raid-required-warning">실행하려면 ${label} 포션을 1개 이상 추가하세요.</div>`;
    }
    party.potions.forEach((potion, potionIndex) => {
      const row = document.createElement("div");
      row.className = "adv-row";
      row.innerHTML = `
        <span data-picker="potion"></span>
        <label class="adv-enh">+<input type="number" min="0" max="40" value="${potion.enh}" aria-label="포션 강화도"></label>
        <button type="button" class="adv-x" aria-label="포션 제외" title="포션 제외">✕</button>`;
      const entry = document.createElement("div");
      entry.className = "potion-order-entry";
      entry.append(partyOrderControls(party.potions, potionIndex, target => {
        markChanged();
        renderEditableParty(side);
        element.querySelectorAll(".raid-edit-potions .party-order-controls")[target]?.querySelector("button:not(:disabled)")?.focus();
      }, "포션"), row);
      potionList.appendChild(entry);
      row.querySelector('[data-picker="potion"]').replaceWith(createSearchPicker({
        value: potion.code,
        choices: potionChoices,
        placeholder: "포션 검색",
        ariaLabel: `${label} 포션 ${potionIndex + 1} 검색`,
        iconRenderer: (holder, choice, imageClass) => itemIcon(holder, choice.code, imageClass),
        onSelect: (code) => {
          party.potions[potionIndex].code = code;
          markChanged();
          renderEditableParty(side);
        },
      }));
      row.querySelector('input[type="number"]').oninput = (event) => {
        potion.enh = clamp(event.target.value, 0, 40);
        event.target.value = potion.enh;
        markChanged();
      };
      row.querySelector(".adv-x").onclick = () => {
        party.potions.splice(potionIndex, 1);
        markChanged();
        renderEditableParty(side);
      };
    });
    element.appendChild(potionList);
  };

  const renderAllProfiles = () => {
    renderProfileState("attacker", attackerProfile);
    renderProfileState("defender", defenderProfile);
    renderEditableParty("attacker");
    renderEditableParty("defender");
    updateOpeningRate();
  };

  async function loadProfile(side, rawQuery, { restoreDraft = false } = {}) {
    const value = String(rawQuery || "").trim();
    if (!value) {
      const state = query(`#raid-${side}-profile`);
      state.className = "raid-profile-state error";
      state.textContent = "닉네임 또는 유저 ID를 입력하세요.";
      return;
    }
    const form = query(`#raid-${side}-form`);
    const button = form.querySelector("button");
    const request = ++imports[side].request;
    imports[side].pending = true;
    imports[side].error = "";
    lastResult = null;
    resultElement.innerHTML = "";
    button.disabled = true;
    renderProfileState(side, null, "공개 프로필을 불러오는 중...");
    try {
      const payload = await api.garden(userQuery(value));
      if (request !== imports[side].request) return;
      imports[side].pending = false;
      const normalized = normalizeRaidProfile(payload, gameData, mode);
      if (side === "attacker") {
        attackerProfile = normalized;
        const canRestore = restoreDraft
          && stored.attackerUserId === normalized.userId
          && stored.attackerParty;
        attackerParty = normalizeEditableParty(canRestore ? stored.attackerParty : normalized.party);
        attackerInput.value = normalized.nickname || normalized.userId;
      } else {
        defenderProfile = normalized;
        const canRestore = restoreDraft && stored.defenderUserId === normalized.userId;
        defenderParty = normalizeEditableParty(canRestore && stored.defenderParty ? stored.defenderParty : normalized.party);
        wardingOverride = canRestore && stored.wardingOverride != null
          ? clamp(stored.wardingOverride, -1, 999) : null;
        defenderInput.value = normalized.nickname || normalized.userId;
      }
      lastResult = null;
      resultElement.innerHTML = "";
      saveSettings();
      renderAllProfiles();
    } catch (error) {
      if (request !== imports[side].request) return;
      imports[side].error = `프로필을 불러오지 못했습니다: ${error.message}`;
      renderProfileState(side, null);
    } finally {
      if (request === imports[side].request) {
        imports[side].pending = false;
        button.disabled = false;
      }
    }
  }

  const rawLogMarkup = (sample) => {
    const rows = sample.events.filter((event) => event.text)
      .map((event) => `<div class="adv-log-r"><span class="adv-log-t">${event.turn}T</span> ${escapeHtml(event.text)}</div>`)
      .join("");
    return `<details class="adv-logbox"><summary>원문 로그 (${sample.events.filter((event) => event.text).length}줄)</summary>
      <div class="adv-log">${rows || `<div class="muted">전투 로그 없음</div>`}</div>
    </details>`;
  };

  const renderRepresentative = (mode) => {
    if (!lastResult) return;
    const sample = mode === "attacker" ? lastResult.attackerSample : lastResult.defenderSample;
    const label = mode === "attacker" ? "공격 선공" : "방어 선공";
    const flow = renderCombatFlow(sample, {
      allyCount: attackerParty.adventurers.length,
      allyLabel: "공격",
      enemyLabel: "방어",
      title: `${label} 대표 전투 흐름`,
      itemName,
    });
    const sampleElement = query("#raid-sample-body");
    sampleElement.innerHTML = `
      <div class="adv-sample ${sample.victory ? "win" : "lose"}">
        ${label}: ${isDuel && sample.timedOut ? "무승부 (200행동 도달)" : sample.victory ? "공격 승리" : "방어 승리"} · ${sample.totalTurns ? `${sample.totalTurns}턴` : "전투 없음"}
      </div>
      ${flow.markup}
      ${rawLogMarkup(sample)}`;
    hydrateCombatIcons(sampleElement, flow, {
      renderAlly: adventurerIcon,
      renderEnemy: adventurerIcon,
    });
    query("#raid-log-tabs").querySelectorAll("button").forEach((button) => {
      button.classList.toggle("active", button.dataset.mode === mode);
    });
  };

  const renderResult = (defenderFirst, attackerFirst, combined, attackerFirstChance, defenderSample, attackerSample, duelResult) => {
    const turnDistribution = Object.entries(combined.winTurnProbabilities)
      .sort((left, right) => Number(left[0]) - Number(right[0]));
    const distributionMarkup = turnDistribution.length
      ? `<div class="raid-turn-distribution">
          <div class="raid-result-section-head"><b>승리 턴 분포</b><span>최종 승리 중 비율</span></div>
          <div>${turnDistribution.map(([turn, probability]) => {
            const share = combined.rate ? probability / combined.rate : 0;
            return `<span class="raid-turn-bar" style="--share:${(share * 100).toFixed(2)}%">
              <b>${Number(turn) === 0 ? "전투 없음" : `${turn}턴`}</b>
              <i><i></i></i>
              <small>${percent(share)}</small>
            </span>`;
          }).join("")}</div>
        </div>`
      : "";

    lastResult = { defenderSample, attackerSample };
    resultElement.innerHTML = `
      <section class="raid-result-summary">
        <div class="raid-final-rate">
          <span>최종 ${battleLabel} 승률</span>
          <b>${percent(duelResult ? duelResult.rate : combined.rate)}</b>
          <small>${duelResult ? `무승부 ${percent(duelResult.drawRate)} · 패배 ${percent(duelResult.lossRate)} · ${duelResult.trials.toLocaleString("ko-KR")}회 (각 2경기)` : `은신·경계석 반영 선공 확률 ${percent(attackerFirstChance)} 가중`}</small>
        </div>
        <div class="raid-conditional-grid">
          <article>
            <span>방어 선공 ${isDuel ? "경기 승률" : ""}</span>
            <b>${percent(defenderFirst.rate)}</b>
            <small>${defenderFirst.wins.toLocaleString("ko-KR")}승 / ${defenderFirst.trials.toLocaleString("ko-KR")}회</small>
          </article>
          <article>
            <span>공격 선공 ${isDuel ? "경기 승률" : ""}</span>
            <b>${percent(attackerFirst.rate)}</b>
            <small>${attackerFirst.wins.toLocaleString("ko-KR")}승 / ${attackerFirst.trials.toLocaleString("ko-KR")}회</small>
          </article>
          <article>
            <span>${isDuel ? "무승부" : "승리 시 평균"}</span>
            <b>${duelResult ? `${duelResult.draws}회` : averageTurn(combined.avgTurnsOnWin)}</b>
            <small>${isDuel ? "1승 1패 또는 시간 초과 포함" : "두 선공 조건 가중"}</small>
          </article>
          <article>
            <span>${isDuel ? "패배" : "패배 시 평균"}</span>
            <b>${duelResult ? `${duelResult.losses}회` : averageTurn(combined.avgTurnsOnLoss)}</b>
            <small>최대 200행동</small>
          </article>
        </div>
      </section>
      ${isDuel ? "" : distributionMarkup}
      <section class="raid-representative">
        <div class="raid-result-section-head"><b>대표 전투</b><span>선공 조건별 고정 시드</span></div>
        <div id="raid-log-tabs" class="raid-log-tabs">
          <button type="button" data-mode="defender" class="active">방어 선공</button>
          <button type="button" data-mode="attacker">공격 선공</button>
        </div>
        <div id="raid-sample-body"></div>
      </section>`;
    query("#raid-log-tabs").querySelectorAll("button").forEach((button) => {
      button.onclick = () => renderRepresentative(button.dataset.mode);
    });
    renderRepresentative("defender");
  };

  async function runSimulation() {
    const errors = editableErrors();
    if (errors.length) {
      resultElement.innerHTML = `<div class="err-box"><b>시뮬레이션을 실행할 수 없습니다.</b>${errors.map((error) => `<span>${escapeHtml(error)}</span>`).join("")}</div>`;
      return;
    }
    const runButton = query("#raid-run");
    runButton.disabled = true;
    runButton.textContent = `선공별 ${RAID_TRIALS.toLocaleString("ko-KR")}회 계산 중...`;
    resultElement.innerHTML = `<div class="raid-result-empty">양측 편성과 포션을 적용해 전투를 계산하고 있습니다.</div>`;
    await new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)));
    try {
      if (disposed) return;
      const currentErrors = editableErrors();
      if (currentErrors.length) {
        resultElement.innerHTML = `<div class="err-box"><b>시뮬레이션을 실행할 수 없습니다.</b>${currentErrors.map((error) => `<span>${escapeHtml(error)}</span>`).join("")}</div>`;
        return;
      }
      const defenderFirst = raidWinRate(
        attackerParty,
        defenderParty,
        gameData,
        "enemy_first_interleaved",
        RAID_TRIALS,
        RAID_SEED,
      );
      const attackerFirst = raidWinRate(
        attackerParty,
        defenderParty,
        gameData,
        "ally_first_interleaved",
        RAID_TRIALS,
        RAID_SEED,
      );
      const attackerFirstChance = raidAttackerOpeningChance(
        stealthEnhancement,
        effectiveWarding()?.enhancements,
      );
      const combined = combineRaidRates(defenderFirst, attackerFirst, attackerFirstChance);
      const defenderSample = simulateRaid(
        attackerParty,
        defenderParty,
        gameData,
        "enemy_first_interleaved",
        RAID_SEED,
      );
      const attackerSample = simulateRaid(
        attackerParty,
        defenderParty,
        gameData,
        "ally_first_interleaved",
        RAID_SEED,
      );
      const duelResult = isDuel ? duelWinRate(attackerParty, defenderParty, gameData, RAID_TRIALS, RAID_SEED) : null;
      renderResult(
        defenderFirst,
        attackerFirst,
        combined,
        attackerFirstChance,
        defenderSample,
        attackerSample,
        duelResult,
      );
    } catch (error) {
      resultElement.innerHTML = `<div class="err-box">시뮬레이션 오류: ${escapeHtml(error.message)}</div>`;
    } finally {
      runButton.disabled = false;
      runButton.textContent = `🛡️ ${battleLabel} 승률 계산 (선공별 ${RAID_TRIALS.toLocaleString("ko-KR")}회)`;
    }
  }

  query("#raid-attacker-form").onsubmit = (event) => {
    event.preventDefault();
    loadProfile("attacker", attackerInput.value);
  };
  query("#raid-defender-form").onsubmit = (event) => {
    event.preventDefault();
    loadProfile("defender", defenderInput.value);
  };
  query("#raid-warding-mode").onchange = (event) => {
    wardingOverride = event.target.value === "profile" ? null
      : event.target.value === "none" ? -1
      : Math.max(0, ...(defenderProfile?.wardingStones?.enhancements || []));
    updateOpeningRate();
    markChanged();
  };
  query("#raid-warding-enh").oninput = (event) => {
    wardingOverride = Math.floor(clamp(event.target.value, 0, 999));
    updateOpeningRate();
    markChanged();
  };
  stealthSelect.onchange = () => {
    stealthEnhancement = stealthSelect.value === "" ? null : clamp(stealthSelect.value, 0, 40);
    updateOpeningRate();
    markChanged();
  };
  query("#raid-run").onclick = runSimulation;
  query("#raid-mode").onchange = (event) => {
    saveSettings();
    disposed = true;
    imports.attacker.request++;
    imports.defender.request++;
    writeStoredSettings({ mode: event.target.value }, "alc_pvp_mode");
    raidSim(body, event.target.value);
  };

  updateOpeningRate();
  renderAllProfiles();

  const initialLoads = [];
  if (stored.attackerUserId) {
    attackerInput.value = stored.attackerUserId;
    initialLoads.push(loadProfile("attacker", stored.attackerUserId, { restoreDraft: true }));
  }
  if (stored.defenderUserId) {
    defenderInput.value = stored.defenderUserId;
    initialLoads.push(loadProfile("defender", stored.defenderUserId, { restoreDraft: true }));
  }
  await Promise.all(initialLoads);
}
