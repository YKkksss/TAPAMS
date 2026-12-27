package catalog

import (
	"errors"
	"testing"
)

func strPtr(v string) *string { return &v }

func floatPtr(v float64) *float64 { return &v }

func TestValidateProductMaterialsWriteWithSchemes(t *testing.T) {
	schemes := []PrintRegionSchemeWrite{
		{
			ID:            "scheme-model-pair",
			Name:          "模特正面+背面双图",
			SampleAssetID: "asset-white-model-1",
			Regions: []PrintRegion{
				{
					Side: "front",
					Placement: PrintRegionPlacement{
						X:            0.12,
						Y:            0.24,
						Width:        0.30,
						Height:       0.38,
						RotationDeg:  0,
						PrintWidthMM: floatPtr(260),
					},
				},
				{
					Side: "back",
					Placement: PrintRegionPlacement{
						X:           0.58,
						Y:           0.22,
						Width:       0.30,
						Height:      0.40,
						RotationDeg: -2.5,
					},
				},
			},
		},
	}

	valid := ProductMaterialsWrite{
		ProductMaterials: []ProductMaterialWrite{
			{
				AssetID:        "asset-white-model-1",
				FileName:       "女童短袖模板-2高清版-白色.jpg",
				Kind:           "model",
				ColorCode:      strPtr("white"),
				Side:           "pair",
				Processing:     "print",
				RegionSchemeID: strPtr("scheme-model-pair"),
				SortNo:         1,
			},
		},
		PrintRegionSchemes: &schemes,
	}
	if err := validateProductMaterialsWrite(valid); err != nil {
		t.Fatalf("合法多区域方案应通过校验，实际报错: %v", err)
	}

	// 兼容旧客户端：省略 print_region_schemes 时应通过校验。
	legacy := ProductMaterialsWrite{
		ProductMaterials: valid.ProductMaterials,
	}
	if err := validateProductMaterialsWrite(legacy); err != nil {
		t.Fatalf("省略 print_region_schemes 应保持向后兼容，实际报错: %v", err)
	}
}

func TestValidateProductMaterialsWriteRejectsInvalidSchemes(t *testing.T) {
	cases := []struct {
		name    string
		schemes []PrintRegionSchemeWrite
	}{
		{
			name: "方案名称为空",
			schemes: []PrintRegionSchemeWrite{
				{
					ID:            "s1",
					Name:          "   ",
					SampleAssetID: "a1",
					Regions:       []PrintRegion{{Side: "front", Placement: PrintRegionPlacement{X: 0.1, Y: 0.1, Width: 0.5, Height: 0.5}}},
				},
			},
		},
		{
			name: "方案无任何区域",
			schemes: []PrintRegionSchemeWrite{
				{
					ID:            "s1",
					Name:          "空区域",
					SampleAssetID: "a1",
					Regions:       []PrintRegion{},
				},
			},
		},
		{
			name: "区域面别非法",
			schemes: []PrintRegionSchemeWrite{
				{
					ID:            "s1",
					Name:          "非法面别",
					SampleAssetID: "a1",
					Regions:       []PrintRegion{{Side: "pair", Placement: PrintRegionPlacement{X: 0.1, Y: 0.1, Width: 0.5, Height: 0.5}}},
				},
			},
		},
		{
			name: "区域坐标越界",
			schemes: []PrintRegionSchemeWrite{
				{
					ID:            "s1",
					Name:          "越界",
					SampleAssetID: "a1",
					Regions:       []PrintRegion{{Side: "back", Placement: PrintRegionPlacement{X: 0.7, Y: 0.2, Width: 0.4, Height: 0.5}}},
				},
			},
		},
		{
			name: "方案 ID 重复",
			schemes: []PrintRegionSchemeWrite{
				{
					ID:            "dup",
					Name:          "一",
					SampleAssetID: "a1",
					Regions:       []PrintRegion{{Side: "front", Placement: PrintRegionPlacement{X: 0.1, Y: 0.1, Width: 0.3, Height: 0.3}}},
				},
				{
					ID:            "dup",
					Name:          "二",
					SampleAssetID: "a2",
					Regions:       []PrintRegion{{Side: "back", Placement: PrintRegionPlacement{X: 0.1, Y: 0.1, Width: 0.3, Height: 0.3}}},
				},
			},
		},
		{
			name: "印花宽度毫米数非法",
			schemes: []PrintRegionSchemeWrite{
				{
					ID:            "s1",
					Name:          "非法宽",
					SampleAssetID: "a1",
					Regions:       []PrintRegion{{Side: "front", Placement: PrintRegionPlacement{X: 0.1, Y: 0.1, Width: 0.3, Height: 0.3, PrintWidthMM: floatPtr(0)}}},
				},
			},
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			schemes := tc.schemes
			err := validateProductMaterialsWrite(ProductMaterialsWrite{
				ProductMaterials:   []ProductMaterialWrite{},
				PrintRegionSchemes: &schemes,
			})
			if !errors.Is(err, ErrInvalid) {
				t.Fatalf("用例 %q 期望返回 ErrInvalid，实际: %v", tc.name, err)
			}
		})
	}
}
