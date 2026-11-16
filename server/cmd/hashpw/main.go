// Admin helper for the focus-reset-password script: reads a password on
// stdin, writes its bcrypt hash to stdout. Lives beside the server so the
// hash comes from the exact library and cost the login path verifies with.
package main

import (
	"fmt"
	"io"
	"os"

	"golang.org/x/crypto/bcrypt"
)

func main() {
	pw, err := io.ReadAll(os.Stdin)
	if err != nil {
		fmt.Fprintln(os.Stderr, "read:", err)
		os.Exit(1)
	}
	if len(pw) < 8 || len(pw) > 72 {
		fmt.Fprintln(os.Stderr, "password must be 8-72 bytes")
		os.Exit(1)
	}
	hash, err := bcrypt.GenerateFromPassword(pw, bcrypt.DefaultCost)
	if err != nil {
		fmt.Fprintln(os.Stderr, "hash:", err)
		os.Exit(1)
	}
	fmt.Print(string(hash))
}
