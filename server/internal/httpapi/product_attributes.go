package httpapi

import (
	"encoding/json"
	"slices"
	"strings"

	m "tapams/server/internal/miaoshou"
)

// 选项只在所属属性内有效。不得使用中文别名推断 ID，也不接受样板里已经下线的选项。
type productRule struct {
	Name      string              `json:"name"`
	AttrName  string              `json:"attrName"`
	Alias     string              `json:"attributeNameAlias"`
	ID        string              `json:"attrId"`
	Mandatory json.RawMessage     `json:"isMandatory"`
	Multiple  json.RawMessage     `json:"isMultipleSelected"`
	Required  []string            `json:"requiredRegions"`
	Optional  []string            `json:"optionalRegions"`
	Links     map[string][]string `json:"valueIdAndRequiredAttrIdsMap"`
	Values    []struct {
		ID   string `json:"id"`
		Name string `json:"name"`
	} `json:"values"`
}

func ruleEnabled(v json.RawMessage) bool {
	switch strings.ToLower(strings.Trim(string(v), "\"")) {
	case "true", "1", "yes":
		return true
	}
	return false
}

func productSelectionsValid(data json.RawMessage, selected []m.CollectBoxProductAttribute) bool {
	var response struct {
		Metadata struct {
			Rules []productRule `json:"categoryProductAttrList"`
		} `json:"categoryMetadata"`
	}
	if len(selected) == 0 || json.Unmarshal(data, &response) != nil {
		return false
	}
	rules := map[string]productRule{}
	required := map[string]bool{}
	for _, r := range response.Metadata.Rules {
		th := slices.Contains(r.Required, "TH")
		if len(r.Required)+len(r.Optional) > 0 && !th && !slices.Contains(r.Optional, "TH") {
			continue
		}
		if _, dup := rules[r.ID]; dup || r.ID == "" {
			return false
		}
		rules[r.ID] = r
		if th || ruleEnabled(r.Mandatory) {
			required[r.ID] = true
		}
	}
	seen := map[string]bool{}
	for _, a := range selected {
		r, ok := rules[a.AttributeID]
		if !ok || seen[r.ID] || len(a.AttributeValues) == 0 || len(a.AttributeValues) > 1 && !ruleEnabled(r.Multiple) {
			return false
		}
		seen[r.ID] = true
		options := map[string]string{}
		for _, v := range r.Values {
			if _, dup := options[v.ID]; dup {
				return false
			}
			options[v.ID] = v.Name
		}
		for _, v := range a.AttributeValues {
			name, ok := options[v.ValueID]
			if !ok || v.ValueID == "" || name != "" && name != v.ValueName {
				return false
			}
			delete(options, v.ValueID)
			for _, id := range r.Links[v.ValueID] {
				required[id] = true
			}
		}
	}
	for id := range required {
		if !seen[id] {
			return false
		}
	}
	return true
}

// 逐店核对仓库，已选仓库失效时不代选别的仓库。
func warehouseAvailable(raw json.RawMessage, shop, warehouse string) bool {
	var reply struct {
		ShopWarehouseList []struct {
			ShopID        json.Number
			WarehouseList []struct {
				ShopID, WarehouseID   json.Number
				WarehouseEffectStatus json.RawMessage
			}
		}
	}
	if shop == "" || warehouse == "" || json.Unmarshal(raw, &reply) != nil {
		return false
	}
	for _, row := range reply.ShopWarehouseList {
		if row.ShopID.String() != shop {
			continue
		}
		for _, w := range row.WarehouseList {
			if w.WarehouseID.String() == warehouse && (w.ShopID == "" || w.ShopID.String() == shop) {
				switch strings.ToLower(strings.Trim(string(w.WarehouseEffectStatus), "\"")) {
				case "1", "true", "active", "effective", "available", "enabled", "normal":
					return true
				}
			}
		}
	}
	return false
}
