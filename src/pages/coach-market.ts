import { SKILL_NAME_TO_ID } from "../mappings/skill-mappings";
import {
	extensionRuntime,
	type FeatureContext,
	type FeatureDefinition,
	type MountedFeature,
	type ResourceStore,
} from "../runtime";
import { isViewSettingEnabled, onViewSettingsChanged } from "../view-settings";

// import { CoachingStaff } from "./coaching-staff";

type CoachType = "regular" | "interim" | "amateur";

type StatStrength = "strongest" | "weakest" | null;

interface Stat {
	rating: number;
	max: boolean;
	strength: StatStrength;
}

interface Stats {
	[id: string]: Stat;
}

interface CoachDataRow {
	[coachId: string]: HTMLTableRowElement;
}

interface ColumnGroupState {
	overallRating: boolean;
	trainingOvr: boolean;
	matchOvr: boolean;
}

const MATCH_SKILL_IDS = ["OFP", "DFP", "BAT", "PP", "PK"];
const COACH_MARKET_RESOURCE = "coachMarket";
const COACH_MARKET_FEATURE_ID = "coach-market-columns";
const COACH_MARKET_OWNED_SELECTOR = `[data-hn-feature="${COACH_MARKET_FEATURE_ID}"]`;
const COACH_MARKET_MIN_MAX_STORAGE_KEY = "hn-coach-market-minmax";
const COACH_MARKET_MIN_MAX_CHECKBOX_ID = "hn-coach-market-min-max";

interface CoachMarketResources {
	marketData: any[];
}

export const coachMarketFeature: FeatureDefinition<CoachMarketResources> = {
	id: COACH_MARKET_FEATURE_ID,
	route: (url) => url.pathname.startsWith("/coaching-staff"),
	target: {
		selector: "div[market-open] table tbody tr",
		resolveRoot: (match) => match.closest("div[market-open]"),
		isReady: (root) =>
			!!root.querySelector("table thead tr") &&
			!!root.querySelector("table tbody tr a.coach-link"),
	},
	getResources: (resources) => getCoachMarketResources(resources),
	mount: (context) => new CoachMarketFeatureInstance(context),
};

export class Coach {
	private stats: Stats;
	private minStats: Stats;
	private maxStats: Stats;
	private coachType: CoachType;
	private isHead: boolean;
	private ovr: number;
	private minOvr: number;
	private maxOvr: number;

	constructor(data: any) {
		// amateur might need to be handled differently later on
		this.coachType = data.interim
			? "interim"
			: data.amateur
				? "amateur"
				: "regular";
		this.isHead = data.job?.head ?? false;
		this.stats = this.parseCoachData(data);
		this.minStats = this.calcMinStats(this.stats);
		this.maxStats = this.calcMaxStats(this.stats);
		this.ovr = data?.rating ?? 0;
		this.minOvr = this.calculateOVR(this.minStats);
		this.maxOvr = this.calculateOVR(this.maxStats);
	}

	private getFloor(): number {
		return this.coachType === "regular" ? 4 : 3;
	}

	private getCap(): number {
		return this.coachType === "regular" ? 10 : 5;
	}

	private parseCoachData(data: any): Stats {
		const stats: Stats = {};

		for (const s of data.skills) {
			stats[s.id] = {
				rating: parseInt(s?.lvl ?? 0),
				max: s?.max ?? false,
				strength: null,
			};
		}

		if (data?.talents?.weakest) {
			const weakestId = SKILL_NAME_TO_ID[data.talents.weakest];
			if (weakestId && stats[weakestId]) {
				stats[weakestId].strength = "weakest";
			}

			data.talents.strongest.forEach((str: string) => {
				const strongestId = SKILL_NAME_TO_ID[str];
				if (strongestId && stats[strongestId]) {
					stats[strongestId].strength = "strongest";
				}
			});
		}

		return stats;
	}

	private calcMinStats(stats: Stats): Stats {
		const minStats = structuredClone(stats);
		const cap = this.getCap();
		const floor = this.getFloor();

		let weakestRating = cap;
		let highestNonStrongestRating = 0;

		// update ratings and find the highest non-strongest rating
		for (const stat of Object.values(minStats)) {
			stat.rating = stat.max ? stat.rating : Math.min(stat.rating + 1, cap);
			if (stat.strength !== "strongest") {
				highestNonStrongestRating = Math.max(
					highestNonStrongestRating,
					stat.rating,
				);
			}
		}

		// find the weakest rating
		for (const stat of Object.values(minStats)) {
			if (stat.strength === "weakest") {
				weakestRating = stat.rating;
			}
		}

		// adjust strongest stats
		for (const stat of Object.values(minStats)) {
			if (
				stat.strength === "strongest" &&
				stat.rating < highestNonStrongestRating
			) {
				stat.rating = highestNonStrongestRating;
			}
		}

		// adjust weakest stats and apply floor
		for (const stat of Object.values(minStats)) {
			if (stat.rating < weakestRating) {
				stat.rating = weakestRating;
			}
			if (stat.rating < floor) {
				stat.rating = floor;
			}
		}

		return minStats;
	}

	private calcMaxStats(stats: Stats): Stats {
		const maxStats: Stats = structuredClone(stats);
		const cap = this.getCap();
		const floor = this.getFloor();

		let strongestRating = cap;
		let lowestNonWeakestRating = cap;

		// find the strongest rating
		for (const stat of Object.values(maxStats)) {
			if (stat.strength === "strongest") {
				strongestRating = Math.min(
					strongestRating,
					stat.max ? stat.rating : cap,
				);
			}
		}

		// update ratings and find the lowest non-weakest rating
		for (const stat of Object.values(maxStats)) {
			if (!stat.max && stat.rating < strongestRating) {
				stat.rating = strongestRating;
			}
			if (stat.strength !== "weakest") {
				lowestNonWeakestRating = Math.min(lowestNonWeakestRating, stat.rating);
			}
		}

		// adjust strongest stats
		for (const stat of Object.values(maxStats)) {
			if (stat.strength === "strongest" && !stat.max && stat.rating < cap) {
				stat.rating = cap;
			}
		}

		// adjust weakest stats and apply floor
		for (const stat of Object.values(maxStats)) {
			if (stat.strength === "weakest" && stat.rating > lowestNonWeakestRating) {
				stat.rating = lowestNonWeakestRating;
			}
			if (stat.rating < floor) {
				stat.rating = floor;
			}
		}

		return maxStats;
	}

	private calculateOVR(stats: Stats): number {
		const statsValues = Object.values(stats);
		const sum = statsValues.reduce(
			(acc: number, stat: Stat) => acc + stat.rating,
			0,
		);
		const avg = sum / statsValues.length;
		const excess = statsValues.reduce(
			(acc: number, stat: Stat) =>
				stat.rating > avg ? acc + stat.rating - avg : acc,
			0,
		);
		const correctedSum = sum + excess;
		const correctedAverage = correctedSum / statsValues.length;
		return Math.round(correctedAverage * 10);
	}

	public getStats(): Stats {
		return this.stats;
	}

	public getMinStats(): Stats {
		return this.minStats;
	}

	public getMaxStats(): Stats {
		return this.maxStats;
	}

	public getCoachType(): CoachType {
		return this.coachType;
	}

	public getIsHead(): boolean {
		return this.isHead;
	}

	public getOvr(): number {
		return this.ovr;
	}

	public getMinOvr(): number {
		return Math.max(this.minOvr, this.ovr);
	}

	public getMaxOvr(): number {
		return Math.max(this.maxOvr, this.ovr);
	}

	private filterMatchStats(stats: Stats): Stats {
		const matchStats: Stats = {};
		for (const id of MATCH_SKILL_IDS) {
			if (stats[id]) {
				matchStats[id] = stats[id];
			}
		}
		return matchStats;
	}

	public getMatchStats(): Stats {
		return this.filterMatchStats(this.stats);
	}

	public getMinMatchStats(): Stats {
		return this.filterMatchStats(this.minStats);
	}

	public getMaxMatchStats(): Stats {
		return this.filterMatchStats(this.maxStats);
	}

	public getMatchOvr(): number {
		return this.calculateOVR(this.getMatchStats());
	}

	public getMinMatchOvr(): number {
		return Math.max(
			this.calculateOVR(this.getMinMatchStats()),
			this.getMatchOvr(),
		);
	}

	public getMaxMatchOvr(): number {
		return Math.max(
			this.calculateOVR(this.getMaxMatchStats()),
			this.getMatchOvr(),
		);
	}

	private filterTrainingStats(stats: Stats): Stats {
		const trainingStats: Stats = {};
		for (const [id, stat] of Object.entries(stats)) {
			if (!MATCH_SKILL_IDS.includes(id)) {
				trainingStats[id] = stat;
			}
		}
		return trainingStats;
	}

	public getTrainingStats(): Stats {
		return this.filterTrainingStats(this.stats);
	}

	public getMinTrainingStats(): Stats {
		return this.filterTrainingStats(this.minStats);
	}

	public getMaxTrainingStats(): Stats {
		return this.filterTrainingStats(this.maxStats);
	}

	public getTrainingOvr(): number {
		return this.calculateOVR(this.getTrainingStats());
	}

	public getMinTrainingOvr(): number {
		return Math.max(
			this.calculateOVR(this.getMinTrainingStats()),
			this.getTrainingOvr(),
		);
	}

	public getMaxTrainingOvr(): number {
		return Math.max(
			this.calculateOVR(this.getMaxTrainingStats()),
			this.getTrainingOvr(),
		);
	}
}

class CoachMarketVisualizer {
	private container: HTMLElement | null = null;
	// private coachingStaff: CoachingStaff | null = null;
	private marketCoaches: Map<string, Coach> = new Map();

	private header: HTMLTableRowElement | null = null;
	private dataRows: CoachDataRow = {};
	private tbody: HTMLTableSectionElement | null = null;
	private lastSignature: string | null = null;
	private renderedCount = 0;

	private columnState: ColumnGroupState = {
		overallRating: false,
		trainingOvr: false,
		matchOvr: false,
	};

	private readonly columnGroupOrder: (keyof ColumnGroupState)[] = [
		"overallRating",
		"matchOvr",
		"trainingOvr",
	];

	private columnToggleButtonListener: (() => void) | null = null;
	private modalObserver: MutationObserver | null = null;
	private showMinMax: boolean = false;

	// public updateCoachingStaff(staff: CoachingStaff) {
	//     this.coachingStaff = staff;
	// }

	public updateMarketCoaches(data: any[]) {
		this.marketCoaches.clear();

		for (const c of data) {
			const coach = new Coach(c);
			this.marketCoaches.set(c.id, coach);
		}
	}

	public mount(container: HTMLElement) {
		this.container = container;
		this.showMinMax = this.loadMinMaxState();
		this.attachColumnToggleListener();
		this.render();
	}

	public detach() {
		this.detachColumnToggleListener();

		if (this.modalObserver) {
			this.modalObserver.disconnect();
			this.modalObserver = null;
		}

		this.clearColumns();

		this.container = null;
		this.header = null;
		this.tbody = null;
		this.dataRows = {};
		this.lastSignature = null;
	}

	// public setColumnState(group: keyof ColumnGroupState, visible: boolean) {
	//     this.columnState[group] = visible;
	//     // this.saveColumnState();
	//     if (this.container) {
	//         this.renderColumns();
	//     }
	// }

	public getColumnState(): ColumnGroupState {
		return { ...this.columnState };
	}

	private getTableContainer(): HTMLElement | null {
		if (!this.container) return null;
		return this.container.querySelector(`div:has(> table)`);
	}

	private initializeTableReferences() {
		if (!this.container) return;

		const tableContainer = this.getTableContainer();

		this.header = tableContainer?.querySelector(`table thead tr`) ?? null;
		this.tbody = tableContainer?.querySelector(`table tbody`) ?? null;

		this.dataRows = {};
		if (!this.tbody) return;

		const rows = this.tbody.querySelectorAll(`tr`);
		rows.forEach((row) => {
			const tableRow = row as HTMLTableRowElement;
			const coachLink = tableRow.querySelector(`a.coach-link`);
			const href = coachLink?.getAttribute("href");
			if (href) {
				const coachId = href.split("/").pop() || "";
				if (coachId) {
					this.dataRows[coachId] = tableRow;
				}
			}
		});
	}

	public render(): void {
		if (!this.container?.isConnected) return;
	
		this.initializeTableReferences();
		this.syncColumnStateFromTable();
	
		if (!this.header || !this.tbody) {
			this.clearColumns();
			this.lastSignature = null;
			return;
		}
	
		if (!this.showMinMax || !isViewSettingEnabled("coachMarket")) {
			if (this.lastSignature === "hidden" && !this.hasColumns()) return;
	
			this.clearColumns();
			this.lastSignature = "hidden";
			return;
		}
	
		const signature = this.getSignature();
		if (this.lastSignature === signature && this.hasCompleteColumns()) return;
	
		this.clearColumns();
		for (const group of this.columnGroupOrder) {
			if (this.columnState[group]) {
				this.renderColumnGroup(group);
			}
		}
		this.lastSignature = signature;
		this.renderedCount =
			this.container.querySelectorAll(COACH_MARKET_OWNED_SELECTOR).length;
	}

	private clearColumns(): void {
		this.container
			?.querySelectorAll(COACH_MARKET_OWNED_SELECTOR)
			.forEach((node) => node.remove());
		this.renderedCount = 0;
	}
	
	private hasColumns(): boolean {
		return !!this.container?.querySelector(COACH_MARKET_OWNED_SELECTOR);
	}
	
	private hasCompleteColumns(): boolean {
		if (!this.container || this.renderedCount === 0) return false;
		return (
			this.container.querySelectorAll(COACH_MARKET_OWNED_SELECTOR).length ===
			this.renderedCount
		);
	}
	
	private getSignature(): string {
		const activeGroups = this.columnGroupOrder
			.filter((group) => this.columnState[group])
			.join(",");
	
		const rows = Object.keys(this.dataRows)
			.map((coachId) => {
				const coach = this.marketCoaches.get(coachId);
				if (!coach) return `${coachId}:-`;
				return [
					coachId,
					coach.getMinOvr(),
					coach.getMaxOvr(),
					coach.getMinMatchOvr(),
					coach.getMaxMatchOvr(),
					coach.getMinTrainingOvr(),
					coach.getMaxTrainingOvr(),
				].join(":");
			})
			.join("|");
	
		return `${activeGroups}::${rows}`;
	}

	private getColumnToggleButton(): HTMLButtonElement | null {
		if (!this.container) return null;
		const buttons =
			this.container.querySelectorAll<HTMLButtonElement>("button");
		return (
			Array.from(buttons).find((btn) =>
				btn.querySelector("svg.fa-table-cells"),
			) ?? null
		);
	}

	private attachColumnToggleListener(): void {
		const toggleButton = this.getColumnToggleButton();
		if (!toggleButton) return;

		this.columnToggleButtonListener = () => {
			this.watchForModal();
		};

		toggleButton.addEventListener("click", this.columnToggleButtonListener);
	}

	private detachColumnToggleListener(): void {
		if (!this.columnToggleButtonListener) return;

		const toggleButton = this.getColumnToggleButton();
		if (toggleButton) {
			toggleButton.removeEventListener(
				"click",
				this.columnToggleButtonListener,
			);
		}
		this.columnToggleButtonListener = null;
	}

	private watchForModal(): void {
		if (this.modalObserver) {
			this.modalObserver.disconnect();
		}

		this.modalObserver = new MutationObserver((mutations) => {
			const modal = document.querySelector(".card-modal");
			if (modal) {
				this.modalObserver?.disconnect();
				this.modalObserver = null;
				this.injectModalCheckboxes(modal as HTMLElement);
			}
		});

		this.modalObserver.observe(document.body, {
			childList: true,
			subtree: true,
		});

		// fall back - stop watching after 2s
		setTimeout(() => {
			this.modalObserver?.disconnect();
			this.modalObserver = null;
		}, 2000);
	}

	private createCheckboxElement(
		id: string,
		label: string,
		checked: boolean,
	): DocumentFragment {
		const fragment = document.createDocumentFragment();

		const input = document.createElement("input");
		input.id = id;
		input.type = "checkbox";
		input.checked = checked;
		input.className = "mr-2 hidden";

		const labelEl = document.createElement("label");
		labelEl.htmlFor = id;
		labelEl.className =
			"flex flex-row items-center font-semibold text-gray-800 cursor-pointer select-none hover:text-orange-500";

		const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
		svg.setAttribute(
			"class",
			`svg-inline--fa ${checked ? "fa-square-check" : "fa-square"} mr-2`,
		);
		svg.setAttribute("aria-hidden", "true");
		svg.setAttribute("focusable", "false");
		svg.setAttribute("data-prefix", checked ? "fas" : "far");
		svg.setAttribute("data-icon", checked ? "square-check" : "square");
		svg.setAttribute("role", "img");
		svg.setAttribute("xmlns", "http://www.w3.org/2000/svg");
		svg.setAttribute("viewBox", "0 0 448 512");

		const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
		path.setAttribute("fill", "currentColor");
		path.setAttribute(
			"d",
			checked
				? "M64 32C28.7 32 0 60.7 0 96L0 416c0 35.3 28.7 64 64 64l320 0c35.3 0 64-28.7 64-64l0-320c0-35.3-28.7-64-64-64L64 32zM337 209L209 337c-9.4 9.4-24.6 9.4-33.9 0l-64-64c-9.4-9.4-9.4-24.6 0-33.9s24.6-9.4 33.9 0l47 47L303 175c9.4-9.4 24.6-9.4 33.9 0s9.4 24.6 0 33.9z"
				: "M384 80c8.8 0 16 7.2 16 16l0 320c0 8.8-7.2 16-16 16L64 432c-8.8 0-16-7.2-16-16L48 96c0-8.8 7.2-16 16-16l320 0zM64 32C28.7 32 0 60.7 0 96L0 416c0 35.3 28.7 64 64 64l320 0c35.3 0 64-28.7 64-64l0-320c0-35.3-28.7-64-64-64L64 32z",
		);

		svg.appendChild(path);
		labelEl.appendChild(svg);

		const span = document.createElement("span");
		span.textContent = label;
		labelEl.appendChild(span);

		fragment.appendChild(input);
		fragment.appendChild(labelEl);

		return fragment;
	}

	private updateCheckboxVisual(input: HTMLInputElement): void {
	    const modal = input.closest(".card-modal") ?? document;
		const label = modal.querySelector(`label[for="${input.id}"]`);
		const svg = label?.querySelector("svg");
		if (!svg) return;

		const checked = input.checked;
		svg.setAttribute(
			"class",
			`svg-inline--fa ${checked ? "fa-square-check" : "fa-square"} mr-2`,
		);
		svg.setAttribute("data-prefix", checked ? "fas" : "far");
		svg.setAttribute("data-icon", checked ? "square-check" : "square");

		const path = svg.querySelector("path");
		if (path) {
			path.setAttribute(
				"d",
				checked
					? "M64 32C28.7 32 0 60.7 0 96L0 416c0 35.3 28.7 64 64 64l320 0c35.3 0 64-28.7 64-64l0-320c0-35.3-28.7-64-64-64L64 32zM337 209L209 337c-9.4 9.4-24.6 9.4-33.9 0l-64-64c-9.4-9.4-9.4-24.6 0-33.9s24.6-9.4 33.9 0l47 47L303 175c9.4-9.4 24.6-9.4 33.9 0s9.4 24.6 0 33.9z"
					: "M384 80c8.8 0 16 7.2 16 16l0 320c0 8.8-7.2 16-16 16L64 432c-8.8 0-16-7.2-16-16L48 96c0-8.8 7.2-16 16-16l320 0zM64 32C28.7 32 0 60.7 0 96L0 416c0 35.3 28.7 64 64 64l320 0c35.3 0 64-28.7 64-64l0-320c0-35.3-28.7-64-64-64L64 32z",
			);
		}
	}

	private injectModalCheckboxes(modal: HTMLElement): void {
	    if (modal.querySelector(`#${COACH_MARKET_MIN_MAX_CHECKBOX_ID}`)) return;
					
		const ovrLabel = modal.querySelector('label[for="OVR"]');
		if (!ovrLabel) return;

		// create Min/Max checkbox
		const minMaxElement = this.createCheckboxElement(
		    COACH_MARKET_MIN_MAX_CHECKBOX_ID,
			"Min/Max",
			this.showMinMax,
		);

		ovrLabel.after(minMaxElement);

		const minMaxInput = modal.querySelector<HTMLInputElement>(
			`#${COACH_MARKET_MIN_MAX_CHECKBOX_ID}`,
		);

		modal
			.querySelector(`label[for="${COACH_MARKET_MIN_MAX_CHECKBOX_ID}"]`)
			?.addEventListener("click", (e) => {
				e.preventDefault();
				if (minMaxInput) {
					minMaxInput.checked = !minMaxInput.checked;
					this.updateCheckboxVisual(minMaxInput);
				}
			});

		// hook into update button
		const updateButton = Array.from(modal.querySelectorAll("button")).find(
			(btn) => btn.textContent?.trim().toLowerCase() === "update",
		);

		if (updateButton) {
			updateButton.addEventListener("click", () => {
				if (minMaxInput) {
					this.showMinMax = minMaxInput.checked;
					this.saveMinMaxState();
					this.lastSignature = null;
					window.setTimeout(() => this.render(), 0);
				}
			});
		}

		const allCheckbox = modal.querySelector<HTMLInputElement>("#all");
		const allLabel = modal.querySelector('label[for="all"]');

		if (allCheckbox && allLabel) {
			allLabel.addEventListener("click", () => {
				setTimeout(() => {
					const newState = allCheckbox.checked;
					if (minMaxInput) {
						minMaxInput.checked = newState;
						this.updateCheckboxVisual(minMaxInput);
					}
				}, 0);
			});
		}
	}

	private renderColumnGroup(group: keyof ColumnGroupState) {
		if (!this.header) return;

		const columns = this.getColumnsForGroup(group);

		// find parent col to insert after
		const parentHeaderText = {
			overallRating: "OVR",
			matchOvr: "MATCH",
			trainingOvr: "DRL",
		}[group];

		const parentHeader = Array.from(this.header.querySelectorAll("th")).find(
			(th) => th.textContent?.trim() === parentHeaderText,
		);

		if (!parentHeader) return;

		const parentIndex = Array.from(this.header.children).indexOf(parentHeader);

		// add headers after parent, (in reverse order)
		let insertAfter = parentHeader;
		columns.forEach((col) => {
			const th = document.createElement("th");
			th.className = parentHeader.className || "text-center px-2";
			th.dataset.hnFeature = COACH_MARKET_FEATURE_ID;
			th.dataset.column = `hn-${col.id}`;
			th.textContent = col.label;
			insertAfter.after(th);
			insertAfter = th;
		});

		// append data cells after parent in each row
		Object.entries(this.dataRows).forEach(([coachId, row]) => {
			const coach = this.marketCoaches.get(coachId);

			const parentCell = row.children[parentIndex];
			if (!parentCell) return;

			let insertAfterCell = parentCell;
			columns.forEach((col) => {
				const td = document.createElement("td");
				td.className =
					(parentCell as HTMLElement).className || "text-center px-2";
				td.dataset.hnFeature = COACH_MARKET_FEATURE_ID;
				td.dataset.column = `hn-${col.id}`;

				if (coach) {
					const value = col.getValue(coach);
					td.appendChild(this.createRatingSpan(value));
				} else {
					td.textContent = "-";
				}

				insertAfterCell.after(td);
				insertAfterCell = td;
			});
		});
	}

	private getColumnsForGroup(group: keyof ColumnGroupState) {
		switch (group) {
			case "overallRating":
				return [
					{
						id: "ovr-min",
						label: "Min",
						getValue: (c: Coach) => c.getMinOvr(),
					},
					{
						id: "ovr-max",
						label: "Max",
						getValue: (c: Coach) => c.getMaxOvr(),
					},
				];
			case "trainingOvr":
				return [
					{
						id: "train-min",
						label: "D.Min",
						getValue: (c: Coach) => c.getMinTrainingOvr(),
					},
					{
						id: "train-max",
						label: "D.Max",
						getValue: (c: Coach) => c.getMaxTrainingOvr(),
					},
				];
			case "matchOvr":
				return [
					{
						id: "match-min",
						label: "M.Min",
						getValue: (c: Coach) => c.getMinMatchOvr(),
					},
					{
						id: "match-max",
						label: "M.Max",
						getValue: (c: Coach) => c.getMaxMatchOvr(),
					},
				];
		}
	}

	private createRatingSpan(ovr: number): HTMLSpanElement {
		const span = document.createElement("span");
		span.className = "badge";
		span.style.userSelect = "none";
		span.textContent = ovr.toString();

		if (window.userData && typeof window.userData.getColorPair === "function") {
			try {
				const [bgColor, color] = window.userData.getColorPair(ovr);
				span.style.backgroundColor = bgColor;
				span.style.color = color;
			} catch (e) {
				console.error("Error getting color pair for OVR:", ovr, e);
			}
		}

		return span;
	}

	private loadMinMaxState(): boolean {
		return localStorage.getItem(COACH_MARKET_MIN_MAX_STORAGE_KEY) === "true";
	}

	private saveMinMaxState(): void {
		localStorage.setItem(COACH_MARKET_MIN_MAX_STORAGE_KEY, String(this.showMinMax));
	}

	private syncColumnStateFromTable(): void {
		if (!this.header) return;

		// check if columns exist in header
		const hasOvr =
			Array.from(this.header.querySelectorAll("th")).some(
				(th) => th.textContent?.trim() === "OVR",
			);
		const hasMat = Array.from(this.header.querySelectorAll("th")).some(
			(th) => th.textContent?.trim() === "MATCH",
		);
		const hasDrl = Array.from(this.header.querySelectorAll("th")).some(
			(th) => th.textContent?.trim() === "DRL",
		);

		this.columnState.overallRating = hasOvr;
		this.columnState.matchOvr = hasMat;
		this.columnState.trainingOvr = hasDrl;
	}

}

class CoachMarketFeatureInstance
	implements MountedFeature<CoachMarketResources>
{
	private readonly visualizer = new CoachMarketVisualizer();
	private readonly unsubscribeViewSettings: () => void;
	private marketData: any[];

	constructor(context: FeatureContext<CoachMarketResources>) {
		this.marketData = context.resources.marketData;
		this.visualizer.updateMarketCoaches(this.marketData);
		this.visualizer.mount(context.root);
		this.unsubscribeViewSettings = onViewSettingsChanged(() => {
			this.visualizer.render();
		});
	}

	public update(context: FeatureContext<CoachMarketResources>): void {
		if (context.resources.marketData !== this.marketData) {
		this.marketData = context.resources.marketData;
		this.visualizer.updateMarketCoaches(this.marketData);
		}
		this.visualizer.render();
	}

	public dispose(): void {
		this.unsubscribeViewSettings();
		this.visualizer.detach();
	}
}

function getCoachMarketResources(
	resources: ResourceStore,
): CoachMarketResources | null {
	if (!resources.has(COACH_MARKET_RESOURCE)) return null;
	return {
		marketData: resources.get<any[]>(COACH_MARKET_RESOURCE) ?? [],
	};
}

export function handleCoachMarketData(data: any[]) {
	extensionRuntime.setResource(COACH_MARKET_RESOURCE, data);
}
