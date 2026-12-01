package main

import (
	"encoding/json"
	"sort"
)

type tagClock struct {
	A float64 `json:"a"`
	R float64 `json:"r,omitempty"`
}

func asTagClocks(v any) (map[string]tagClock, bool) {
	if v == nil {
		return nil, false
	}
	raw, err := json.Marshal(v)
	if err != nil {
		return nil, false
	}
	var clocks map[string]tagClock
	if err := json.Unmarshal(raw, &clocks); err != nil {
		return nil, false
	}
	return clocks, true
}

// mergeTagSets merges the OR-Set clocks of two rows: per tag, take the max
// of the add and remove clocks; a tag is a member iff its latest add is at
// least as new as its latest remove (add wins ties). Returns the merged
// clocks and the membership list ordered by add time.
func mergeTagSets(a, b map[string]tagClock) (map[string]tagClock, []string) {
	clocks := map[string]tagClock{}
	for id, c := range a {
		clocks[id] = c
	}
	for id, c := range b {
		existing, ok := clocks[id]
		if !ok {
			clocks[id] = c
			continue
		}
		if c.A > existing.A {
			existing.A = c.A
		}
		if c.R > existing.R {
			existing.R = c.R
		}
		clocks[id] = existing
	}
	type member struct {
		id string
		at float64
	}
	members := []member{}
	for id, c := range clocks {
		if c.A >= c.R && c.A > 0 {
			members = append(members, member{id, c.A})
		}
	}
	sort.Slice(members, func(i, j int) bool {
		if members[i].at != members[j].at {
			return members[i].at < members[j].at
		}
		return members[i].id < members[j].id
	})
	ids := make([]string, len(members))
	for i, m := range members {
		ids[i] = m.id
	}
	return clocks, ids
}

type crdtElement struct {
	P string `json:"p"`
	C string `json:"c"`
	D int    `json:"d,omitempty"`
}

func mergeLWW(serverData, clientData json.RawMessage) (json.RawMessage, error) {
	var serverObj, clientObj map[string]any
	if err := json.Unmarshal(serverData, &serverObj); err != nil {
		return nil, err
	}
	if err := json.Unmarshal(clientData, &clientObj); err != nil {
		return nil, err
	}
	serverClocks := fieldClocks(serverObj)
	clientClocks := fieldClocks(clientObj)

	fields := map[string]bool{}
	for f := range serverObj {
		fields[f] = true
	}
	for f := range clientObj {
		fields[f] = true
	}
	for f := range serverClocks {
		fields[f] = true
	}
	for f := range clientClocks {
		fields[f] = true
	}
	delete(fields, "_f")
	delete(fields, "_v")

	merged := map[string]any{}
	mergedClocks := map[string]any{}
	for f := range fields {
		st, ct := serverClocks[f], clientClocks[f]
		src := serverObj
		if ct > st {
			src = clientObj
		}
		if v, ok := src[f]; ok {
			merged[f] = v
		}
		// A field absent from the winner stays absent (field deletion),
		// but its clock is kept so the deletion itself wins later merges.
		if st > ct {
			mergedClocks[f] = st
		} else {
			mergedClocks[f] = ct
		}
	}

	// Description: when both sides carry the CRDT, merge it element-wise
	// and re-derive the visible string - concurrent text edits combine.
	if sCrdt, ok := asCrdt(serverObj["descriptionCrdt"]); ok {
		if cCrdt, ok := asCrdt(clientObj["descriptionCrdt"]); ok {
			combined := mergeCrdt(sCrdt, cCrdt)
			merged["descriptionCrdt"] = combined
			text := crdtText(combined)
			if text == "" {
				delete(merged, "description")
			} else {
				merged["description"] = text
			}
		}
	}

	// Tags: when both sides carry OR-Set clocks, merge them element-wise -
	// concurrent tag adds/removes from different devices all survive.
	if sTags, ok := asTagClocks(serverObj["tagClocks"]); ok {
		if cTags, ok := asTagClocks(clientObj["tagClocks"]); ok {
			clocks, members := mergeTagSets(sTags, cTags)
			merged["tagClocks"] = clocks
			merged["tagIds"] = members
		}
	}

	merged["_f"] = mergedClocks
	return json.Marshal(merged)
}
