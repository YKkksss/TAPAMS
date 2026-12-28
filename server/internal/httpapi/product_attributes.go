package httpapi

import (
	"encoding/json"
	"slices"
	"strings"

	m "tapams/server/internal/miaoshou"
)

// 选项只在所属属性内有效。不得使用中文别名推断 ID，也不接受样板里已经下线的选项。
type productRule struct {
	Name      string                       `json:"name"`
	AttrName  string                       `json:"attrName"`
	Alias     string                       `json:"attributeNameAlias"`
	ID        string                       `json:"attrId"`
	Mandatory json.RawMessage              `json:"isMandatory"`
	Multiple  json.RawMessage              `json:"isMultipleSelected"`
	Required  []string                     `json:"requiredRegions"`
	Optional  []string                     `json:"optionalRegions"`
	Links     map[string][]string          `json:"valueIdAndRequiredAttrIdsMap"`
	Certs     map[string][]json.RawMessage `json:"valueIdAndRequiredCertificationIdsMap"`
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
	return productSelectionProblem(data, selected) == nil
}

func attributeProblem(id, name, reason string) *listingProblem {
	if name == "" {
		name = id
	}
	return problem("ATTRIBUTE_INVALID", "settings.attributes."+id, "商品属性「"+name+"」"+reason)
}

func (r productRule) label() string {
	for _, name := range []string{r.Alias, r.Name, r.AttrName, r.ID} {
		if name != "" {
			return name
		}
	}
	return ""
}

func productSelectionProblem(data json.RawMessage, selected []m.CollectBoxProductAttribute) *listingProblem {
	var response struct {
		Metadata struct {
			Rules []productRule `json:"categoryProductAttrList"`
		} `json:"categoryMetadata"`
	}
	if json.Unmarshal(data, &response) != nil || len(response.Metadata.Rules) == 0 {
		return dictionaryProblem("类目属性")
	}
	rules := map[string]productRule{}
	required := map[string]bool{}
	for _, r := range response.Metadata.Rules {
		th := slices.Contains(r.Required, "TH")
		if len(r.Required)+len(r.Optional) > 0 && !th && !slices.Contains(r.Optional, "TH") {
			continue
		}
		if _, dup := rules[r.ID]; dup || r.ID == "" {
			return dictionaryProblem("类目属性")
		}
		rules[r.ID] = r
		if th || ruleEnabled(r.Mandatory) {
			required[r.ID] = true
		}
	}
	seen := map[string]bool{}
	for _, a := range selected {
		r, ok := rules[a.AttributeID]
		if !ok {
			return attributeProblem(a.AttributeID, a.AttributeNameAlias, "已不适用于当前类目，请重新选择")
		}
		if seen[r.ID] || len(a.AttributeValues) == 0 || len(a.AttributeValues) > 1 && !ruleEnabled(r.Multiple) {
			return attributeProblem(r.ID, r.label(), "的选项数量不符合当前规则，请重新选择")
		}
		seen[r.ID] = true
		options := map[string]string{}
		for _, v := range r.Values {
			if _, dup := options[v.ID]; dup {
				return dictionaryProblem("类目属性选项")
			}
			options[v.ID] = v.Name
		}
		for _, v := range a.AttributeValues {
			name, ok := options[v.ValueID]
			if !ok || v.ValueID == "" || name != "" && name != v.ValueName {
				return attributeProblem(r.ID, r.label(), "的选项「"+v.ValueName+"」已失效或变更，请重新选择")
			}
			if len(r.Certs[v.ValueID]) > 0 {
				return attributeProblem(r.ID, r.label(), "的选项「"+v.ValueName+"」需要提供资质，请核实")
			}
			delete(options, v.ValueID)
			for _, id := range r.Links[v.ValueID] {
				required[id] = true
			}
		}
	}
	for _, r := range response.Metadata.Rules {
		if required[r.ID] && !seen[r.ID] {
			return attributeProblem(r.ID, r.label(), "为必填项，请补充后重新核对")
		}
	}
	for id := range required {
		if !seen[id] {
			return attributeProblem(id, id, "为关联必填项，请核实类目资料")
		}
	}
	if len(selected) == 0 {
		return problem("ATTRIBUTE_INVALID", "settings.attributes", "请补充商品属性")
	}
	return nil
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
