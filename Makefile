NODE := mise exec node --

.PHONY: renovate
renovate:
	mise trust --yes
	$(NODE) npm ci --ignore-scripts
	$(NODE) npm run build
	$(NODE) node scripts/renovate.ts
