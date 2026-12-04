// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

// A small constant-product pool for two Hedera (HTS) tokens: test naira (tNGN) and test dollars (tUSDC).
// HTS tokens expose the ERC-20 interface at their EVM address, so the pool moves them with
// transfer / transferFrom. The pool associates itself with both tokens through the HTS precompile.

interface IERC20 {
    function balanceOf(address) external view returns (uint256);
    function transfer(address to, uint256 amount) external returns (bool);
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
}

interface IHederaTokenService {
    function associateToken(address account, address token) external returns (int64);
}

contract ShieldPool {
    address public immutable tokenA; // tNGN
    address public immutable tokenB; // tUSDC
    address public owner;
    uint256 public constant FEE_BPS = 30; // 0.30%
    bool public ready;

    event Swap(address indexed trader, address indexed tokenIn, uint256 amountIn, uint256 amountOut);

    constructor(address _tokenA, address _tokenB) {
        tokenA = _tokenA;
        tokenB = _tokenB;
        owner = msg.sender;
    }

    // Called once after deploy: lets the pool hold both tokens.
    function init() external {
        require(msg.sender == owner, "owner");
        require(!ready, "done");
        IHederaTokenService hts = IHederaTokenService(address(0x167));
        int64 a = hts.associateToken(address(this), tokenA);
        int64 b = hts.associateToken(address(this), tokenB);
        require(a == 22 && b == 22, "associate");
        ready = true;
    }

    function reserves() public view returns (uint256 rA, uint256 rB) {
        rA = IERC20(tokenA).balanceOf(address(this));
        rB = IERC20(tokenB).balanceOf(address(this));
    }

    function quote(address tokenIn, uint256 amountIn) public view returns (uint256) {
        (uint256 rA, uint256 rB) = reserves();
        (uint256 rIn, uint256 rOut) = tokenIn == tokenA ? (rA, rB) : (rB, rA);
        require(tokenIn == tokenA || tokenIn == tokenB, "token");
        uint256 inAfterFee = amountIn * (10000 - FEE_BPS);
        return (inAfterFee * rOut) / (rIn * 10000 + inAfterFee);
    }

    // The trader must first approve this pool (an HTS allowance) for amountIn of tokenIn.
    function swap(address tokenIn, uint256 amountIn, uint256 minOut) external returns (uint256 out) {
        require(ready, "not ready");
        out = quote(tokenIn, amountIn);
        require(out >= minOut, "slippage");
        address tokenOut = tokenIn == tokenA ? tokenB : tokenA;
        require(IERC20(tokenIn).transferFrom(msg.sender, address(this), amountIn), "pull");
        require(IERC20(tokenOut).transfer(msg.sender, out), "push");
        emit Swap(msg.sender, tokenIn, amountIn, out);
    }
}
