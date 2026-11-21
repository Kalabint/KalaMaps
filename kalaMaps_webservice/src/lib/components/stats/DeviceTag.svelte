<!--
  A device's name behind a dot in its colour: the tag at the end of a drive row
  that lists several devices (DriveRows' `tag`).
-->
<script lang="ts">
	let { name, color }: { name: string | undefined; color: string | undefined } = $props();
</script>

<span><span class="dot" style:background={color}></span>{name}</span>

<style>
	.dot {
		display: inline-block;
		width: 8px;
		height: 8px;
		margin-right: 5px;
		border-radius: 50%;
	}
</style>
